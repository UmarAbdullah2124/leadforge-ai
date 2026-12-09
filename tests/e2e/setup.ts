import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { finishFixtureSuffix,seedFixturePair } from '../fixtures';

export default async function setup() {
  if(process.env.LOCAL_DEMO!=='true')throw new Error('Run browser checks against the local demo stack.');
  const name='QA '+randomUUID().slice(0,7);
  process.env.LEADFORGE_QA_SUFFIX=name;
  for(const project of ['desktop','phone']) seedFixturePair(' '+name+' '+project);
  return async()=>{
    // Keep the two scoped removals in the same connection lifetime.
    await finishFixtureSuffix(' '+name);
  };
}
