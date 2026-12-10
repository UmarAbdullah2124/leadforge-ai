import { POST as wake } from '../dist/vercel/work-tick.mjs';

export function POST(request) {
  return wake(request);
}
