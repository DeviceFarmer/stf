// RethinkDB can report a failed write in the result instead of rejecting
export default function checkWritten<T extends {errors: number, first_error?: unknown}>(stats: T) {
  if (stats.errors) {
    throw new Error(String(stats.first_error))
  }
  return stats
}
