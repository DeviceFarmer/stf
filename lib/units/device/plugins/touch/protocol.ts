interface Position {
  x: number
  y: number
  pressure: number
}

/** The d/m/u/c commands that native minitouch and STFService both understand. */
export class TouchProtocol {
  private readonly active = new Set<number>()
  private readonly pending = new Map<number, Position | null>()

  constructor(
    private readonly write: (command: string) => void
  , private readonly maxContacts: () => number
  ) {}

  private valid(contact: number): boolean {
    return Number.isInteger(contact) && contact >= 0 &&
      contact < Math.min(32, this.maxContacts())
  }

  down(contact: number, position: Position) {
    if (this.valid(contact)) {
      this.pending.set(contact, position)
    }
  }

  move(contact: number, position: Position) {
    const pressed = this.pending.has(contact) ? this.pending.get(contact) : this.active.has(contact)
    if (this.valid(contact) && pressed) {
      this.pending.set(contact, position)
    }
  }

  up(contact: number) {
    if (this.valid(contact)) {
      this.pending.set(contact, null)
    }
  }

  commit() {
    const commands: string[] = []
    for (const [contact, position] of this.pending) {
      if (position) {
        const type = this.active.has(contact) ? 'm' : 'd'
        commands.push(`${type} ${contact} ${position.x} ${position.y} ${position.pressure}\n`)
      }
      else if (this.active.has(contact)) {
        commands.push(`u ${contact}\n`)
      }
    }
    if (commands.length) {
      this.write(commands.join('') + 'c\n')
      for (const [contact, position] of this.pending) {
        if (position) {
          this.active.add(contact)
        }
        else {
          this.active.delete(contact)
        }
      }
    }
    this.pending.clear()
  }

  finish(heldContacts: ReadonlySet<number>) {
    for (const contact of heldContacts) {
      this.up(contact)
    }
    this.commit()
  }

  reset() {
    // Drop commands which were never committed. Flushing a pending down before
    // its up would create an unintended tap.
    this.pending.clear()
    if (this.active.size) {
      const contacts = [...this.active].sort((left, right) => right - left)
      // Older STFService versions reported a single update as slot zero, so lift
      // it as well. Native minitouch and STFService 3 ignore an up for a contact
      // that is not down.
      if (!this.active.has(0)) {
        contacts.push(0)
      }
      this.write(contacts.map(contact => `u ${contact}\n`).join('') + 'c\n')
      this.active.clear()
    }
  }
}
