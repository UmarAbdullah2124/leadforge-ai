import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import { createApp } from './http';
import { assertHostedRuntime,hostedDemo,publicDemo } from './demo';
import { meterPool,pool } from './db';
import { logEvent } from './telemetry';
import { closeDemoPool } from './services/public-demo';
import { closeProviderCoordination } from './provider-coordination';
assertHostedRuntime('web');
const app = createApp();
const dist=resolve('apps/web/dist');
if (hostedDemo && !publicDemo && (process.env.SERVE_WEB !== 'true' || !existsSync(resolve(dist,'index.html')))) {
  throw new Error('Build the frontend and set SERVE_WEB=true for the hosted demo.');
}
if (process.env.SERVE_WEB==='true' && existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/.*/,(_req,res)=>res.sendFile(resolve(dist,'index.html')));
}
const port=Number(process.env.PORT||'4000');
const server=app.listen(port,hostedDemo?'0.0.0.0':'127.0.0.1',()=>logEvent('api_started',{port}));
server.requestTimeout=30000;
server.headersTimeout=10000;
function stop() {
  const deadline=setTimeout(()=>server.closeAllConnections(),25000).unref();
  server.close(()=>{
    closeProviderCoordination();
    void Promise.all([pool.end(),meterPool.end(),closeDemoPool()]).finally(()=>clearTimeout(deadline));
  });
}
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
