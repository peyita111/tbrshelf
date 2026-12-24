/** Prevent a shelf refresh from replacing changes made while it was loading. */
export function createShelfWriteTracker() {
  let generation = 0
  let activeWrites = 0

  return {
    begin() {
      generation += 1
      activeWrites += 1
      let finished = false
      return () => {
        if (finished) return
        finished = true
        activeWrites -= 1
        generation += 1
      }
    },
    snapshot() {
      return activeWrites === 0 ? generation : null
    },
    isCurrent(snapshot: number | null) {
      return snapshot !== null && activeWrites === 0 && snapshot === generation
    },
  }
}

export const shelfWrites = createShelfWriteTracker()
