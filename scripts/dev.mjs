import concurrently from 'concurrently';

const url = 'http://localhost:5173';
const request = { redirect: 'manual', signal: AbortSignal.timeout(1500) };
const page = await fetch(url, request).catch(() => null);
const existing = page?.ok && (await page.text()).includes('<title>LeadForge AI</title>');

if (existing) {
  const health = await fetch(url + '/api/v1/health', {
    ...request, signal: AbortSignal.timeout(1500),
  }).then(response => response.ok ? response.json() : null).catch(() => null);

  if (health?.status === 'ok') {
    console.log('LeadForge AI is already running at ' + url);
  } else {
    console.error('LeadForge AI is listening on port 5173, but its API is unavailable. Restart the existing dev session.');
    process.exitCode = 1;
  }
} else if (page) {
  console.error('Port 5173 is already serving another application. Free that port before starting LeadForge AI.');
  process.exitCode = 1;
} else {
  const commands = ['web', 'api', 'worker'].map(name => ({ name, command: 'npm run dev:' + name }));
  const { result } = concurrently(commands, { prefix: 'name', killOthersOn: ['success', 'failure'] });
  try {
    await result;
  } catch {
    process.exitCode = 1;
  }
}
