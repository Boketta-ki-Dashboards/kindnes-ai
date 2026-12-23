import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {loadPipelineConfig} from '../src/core/config';
import {abs} from '../src/core/paths';
import {directConfig, produceDirect} from '../src/jobs/direct-edit';

describe('direct production order (supplied clip stays untouched)', () => {
  it('uses job-local settings and leaves the global config and approved outro alone', () => {
    const before = JSON.stringify(loadPipelineConfig());
    const c = directConfig(45);
    expect(c.story.kenBurns).toBe(0);
    expect(c.story.maxSec).toBeGreaterThanOrEqual(45);
    expect(JSON.stringify(loadPipelineConfig())).toBe(before);
    expect(c.outro).toEqual(loadPipelineConfig().outro);
  });
  it('refuses a clip that is longer than the song before the drop instead of shortening it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kai-direct-'));
    const f = path.join(dir, 'TEST_long.mp4');
    spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=gray:s=64x80:r=30:d=49', '-pix_fmt', 'yuv420p', f]);
    await expect(produceDirect({file: f, name: 'TEST_long'})).rejects.toThrow(/longer than the song before the drop.*not shortened/);
    fs.rmSync(dir, {recursive: true, force: true});
    fs.rmSync(abs('media/direct/TEST_long.mp4'), {force: true});
  });
});
