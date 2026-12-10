import { POST as consume } from '../dist/vercel/worker.mjs';

export function POST(request) {
  return consume(request);
}
