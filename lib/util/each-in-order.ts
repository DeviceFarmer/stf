// Runs fn for one item after another, and stops at the first failure
export default async function eachInOrder<T>(items: T[], fn: (item: T) => unknown) {
  for (const item of items) {
    await fn(item)
  }
}
