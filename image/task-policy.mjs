// Only tasks with no previous assignee follow the default connection.
export function assignmentFor(requested, { connections, defaultConnectionId }) {
  if (requested === undefined || requested === 'legacy') {
    return { agentConnectionId: defaultConnectionId ? { $in: [] } : null }
  }
  if (typeof requested !== 'string' || !connections.some(c => c.id === requested)) return null
  return { agentConnectionId: requested === defaultConnectionId ? { $in: [requested, null] } : requested }
}

// After undo commits, even an empty change list can still need a PDF receipt.
export function cancellableTask() {
  return {
    status: 'pending', reservation: { $exists: false }, 'changes.0': { $exists: false },
    lastUndo: { $ne: true },
  }
}

// An undo is a desktop action. Its commit removes the last change before the new
// PDF is compiled. Permit recovery of that receipt even after the phone left.
export function needsLiveDevice(task, operation = 'get') {
  if (!task?.automatic || !task.mobile) return false
  if (operation === 'approve' || operation === 'reserve') return true
  return task.status === 'pending' && !task.reservation && !task.changes?.length && !task.lastUndo
}
