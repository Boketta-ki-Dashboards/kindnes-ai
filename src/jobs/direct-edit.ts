/**
 * Direct production order: one supplied clip -> finished TikTok, the clip itself untouched.
 *
 * Uses the normal planner, V4 audio engine, renderer and QC, but with job-local settings
 * (the global config and the approved outro are not changed):
 *  - the whole clip from the first to the last frame, one segment, original speed
 *  - no Ken-Burns push-in and no flash on the last story frames
 *  - outro V4 with the dictionary definition
 *  - higher capture / encode quality
 * A clip that does not fit in front of the drop is refused, never shortened.
 */
import fs from 'node:fs';
import path from 'node:path';
import {PATHS, abs, rel} from '../core/paths.js';
import {ensureDir, writeJson} from '../core/fsutil.js';
import {logger} from '../core/logger.js';
import {loadAssetsConfig, loadMusicConfig, loadPipelineConfig, type PipelineConfig} from '../core/config.js';
import {runAnalysis} from '../core/python.js';
import {loadBeatMap, maxStoryBeforeDrop} from '../music/beatmap.js';
import {buildEditPlan} from '../edit/planner.js';
import type {EditPlan} from '../edit/plan-types.js';
import type {VideoAnalysis} from '../outro/outro.js';
import {ffprobe} from '../media/ffmpeg.js';
import {renderPlan} from '../render/render.js';
import {qualityCheck, type QcReport} from '../render/qc.js';

const log = logger('direct');

export interface DirectOptions {
  file: string;
  name: string;
  /** Gain of the clip's own sound in dB (default -4; -90 or lower mutes it). */
  storyGainDb?: number;
  /** The clip was checked and contains no speech: no ducking. */
  noSpeech?: boolean;
}

/** Job-local copy of the pipeline config; the file on disk stays as it is. */
export function directConfig(clipSec: number): PipelineConfig {
  const cfg = structuredClone(loadPipelineConfig());
  cfg.story.kenBurns = 0;
  cfg.story.minSec = 0;
  cfg.story.maxSec = Math.max(cfg.story.maxSec, clipSec);
  cfg.video.crf = 15;
  cfg.video.jpegQuality = 97;
  cfg.video.audioBitrate = '320k';
  // the clip's sound hands over to the rising song instead of stopping at the drop
  cfg.audio.storyFadeAtDropSec = 2.5;
  return cfg;
}

export async function produceDirect(o: DirectOptions): Promise<{output: string; plan: EditPlan; qc: QcReport}> {
  if (!o.file || !fs.existsSync(o.file)) throw new Error(`clip not found: ${o.file}`);
  const src = path.join('media', 'direct', `${o.name.replace(/[^\w-]/g, '_')}${path.extname(o.file)}`);
  ensureDir(path.dirname(abs(src)));
  if (path.resolve(o.file) !== abs(src)) fs.copyFileSync(o.file, abs(src));

  const v = ffprobe(abs(src)).streams.find((s) => s.codec_type === 'video');
  const clipFrames = Number((v as {nb_frames?: string} | undefined)?.nb_frames);
  const clipSec = Number(v?.duration);
  const cfg = directConfig(clipSec);
  const music = loadMusicConfig();
  if (!(clipSec > 0)) throw new Error('clip has no readable video duration');
  if (clipSec > maxStoryBeforeDrop(music)) throw new Error(`clip (${clipSec.toFixed(2)} s) is longer than the song before the drop (${maxStoryBeforeDrop(music).toFixed(2)} s) – not shortened; the intro needs an extension first`);

  const work = path.join(PATHS.cache, 'direct');
  ensureDir(work);
  const [analysis, song] = await Promise.all([
    runAnalysis<VideoAnalysis & {speech?: {segments: [number, number][]}}>(['video', abs(src)], path.join(work, `${o.name}.video.json`)),
    runAnalysis<{segments: unknown[]}>(['locate', abs(src), '--song', abs(music.track), '--threshold', String(cfg.audio.songDetectSimilarity)], path.join(work, `${o.name}.song.json`)),
  ]);
  if (o.noSpeech) analysis.speech = {segments: []};
  const songInClip = song.segments.length > 0;
  const gainDb = o.storyGainDb ?? -4;

  const plan = buildEditPlan({
    jobId: o.name,
    candidateId: 'direct',
    storySrc: src,
    analysis,
    config: cfg,
    music,
    beatmap: loadBeatMap(music),
    assets: loadAssetsConfig(),
    overrides: {storyIn: 0, storyOut: clipSec, variant: 'V4', outroOverlay: 'dictionary', framing: 'fit-blur', storyAudioGain: songInClip || gainDb <= -90 ? 0 : Math.pow(10, gainDb / 20)},
    songInClip,
  });
  plan.transition.leadFrames = 0;
  const seg = plan.story.segments;
  if (seg.length !== 1 || seg[0].srcIn !== 0 || Math.round(plan.story.duration * plan.fps) !== Math.round(clipSec * plan.fps)) throw new Error('plan would alter the clip – aborted');
  log.info(`clip ${clipFrames} frames / ${clipSec} s -> story 0–${plan.story.duration} s, song from ${plan.music.songStart} s, drop at ${plan.outro.start} s`);

  const output = path.join(PATHS.output, 'direct', o.name, `${o.name}.mp4`);
  await renderPlan(plan, cfg, output);
  const qc = await qualityCheck(output, plan, {cfg, audioDramaturgy: true, repetition: true});
  const jobDir = path.join(PATHS.jobs, `direct_${o.name}`);
  writeJson(path.join(jobDir, 'plan.json'), plan);
  writeJson(path.join(jobDir, 'qc.json'), {...qc, file: rel(output)});
  return {output, plan, qc};
}
