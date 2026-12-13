export const INDEX_BATCH_SIZE = 256;

// synchronous lookups use the same index builders as the interruptible page scan.
export function finish<T>(batches: Generator<void, T>): T {
  let step = batches.next();
  while (!step.done) step = batches.next();
  return step.value;
}
