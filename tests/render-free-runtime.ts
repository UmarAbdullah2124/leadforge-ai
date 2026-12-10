import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

export function renderFreeRuntime(project: string, env: Record<string, string>) {
  const name = project + '-web';
  const runtimeEnv = { ...env, SUPABASE_URL: 'http://127.0.0.1:5085', REDIS_URL: 'redis://redis:6379' };
  function docker(args: string[], description: string) {
    const result = spawnSync('docker', args, { env: { ...process.env, ...runtimeEnv }, encoding: 'utf8', timeout: 90_000 });
    assert.equal(result.status, 0, `${description}: ${result.error?.message ?? result.stderr}`);
    return result.stdout.trim();
  }
  const ports = process.env.RENDER_TEST_USE_DOCKER_EXEC_RELAY === 'true' ? [] :
    ['-p', '127.0.0.1:5081:5081', '-p', '127.0.0.1:5085:5085'];
  docker(['create', '--name', name, '--init', '--network', project + '_default', ...ports,
    '--cpus', '0.1', '--memory', '512m', '--memory-swap', '512m',
    ...Object.keys(runtimeEnv).flatMap(key => ['-e', key]), 'leadforge-portfolio-runtime:render-test',
    'node', '--import', '/tmp/render-free-proxy.mjs', 'scripts/start-portfolio.mjs'], 'Create constrained Render rehearsal');
  try {
    docker(['cp', 'tests/render-free-proxy.mjs', name + ':/tmp/render-free-proxy.mjs'], 'Install local-only dependency relays');
  } catch (error) {
    docker(['rm', '-f', name], 'Remove failed rehearsal container');
    throw error;
  }
  const checkOom = () => assert.equal(docker(['inspect', '--format', '{{.State.OOMKilled}}', name], 'Check OOM status'), 'false');
  return {
    start: () => { docker(['start', name], 'Start co-located app'); },
    stop: (force = false) => {
      docker(force ? ['kill', name] : ['stop', '--timeout', '30', name], 'Stop co-located app');
      checkOom();
      const code = docker(['inspect', '--format', '{{.State.ExitCode}}', name], 'Check process shutdown');
      assert.equal(code, force ? '137' : '0');
    },
    memory: (label: string) => {
      const stats = docker(['exec', name, 'cat', '/sys/fs/cgroup/memory.current', '/sys/fs/cgroup/memory.peak',
        '/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/cpu.max'], 'Measure constrained app');
      const [current, peak, limit, cpu] = stats.split(/\r?\n/);
      assert.equal(Number(limit), 512 * 1024 * 1024);
      const [quota, period] = cpu.split(' ').map(Number);
      assert.equal(quota / period, 0.1);
      console.log('Render rehearsal memory', JSON.stringify({label,currentBytes:Number(current),peakBytes:Number(peak),limitBytes:Number(limit)}));
    },
    remove: () => {
      try {checkOom();}
      finally {docker(['rm', '-f', name], 'Remove rehearsal container');}
    },
  };
}
