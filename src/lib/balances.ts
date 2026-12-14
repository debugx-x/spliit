import { Participant, SplitMode } from '@prisma/client'
import { match } from 'ts-pattern'

export type Balances = Record<
  Participant['id'],
  { paid: number; paidFor: number; total: number }
>

export type Reimbursement = {
  from: Participant['id']
  to: Participant['id']
  amount: number
}

// The parts of an expense that balances need
export type BalanceExpense = {
  amount: number
  splitMode: SplitMode
  paidBy: { id: Participant['id'] }
  paidFor: { participant: { id: Participant['id'] }; shares: number }[]
}

// Each participant's share of an expense, in cents (not rounded). The last
// participant gets what's left, so the shares add up to the amount exactly.
export function splitExpense(
  expense: BalanceExpense,
): { participantId: Participant['id']; amount: number }[] {
  const paidFors = expense.paidFor
  const totalPaidForShares = paidFors.reduce(
    (sum, paidFor) => sum + paidFor.shares,
    0,
  )
  let remaining = expense.amount
  return paidFors.map((paidFor, index) => {
    const isLast = index === paidFors.length - 1

    const [shares, totalShares] = match(expense.splitMode)
      .with('EVENLY', () => [1, paidFors.length])
      .with('BY_SHARES', () => [paidFor.shares, totalPaidForShares])
      .with('BY_PERCENTAGE', () => [paidFor.shares, totalPaidForShares])
      .with('BY_AMOUNT', () => [paidFor.shares, totalPaidForShares])
      .exhaustive()

    const dividedAmount = isLast
      ? remaining
      : (expense.amount * shares) / totalShares
    remaining -= dividedAmount
    return { participantId: paidFor.participant.id, amount: dividedAmount }
  })
}

export function getBalances(expenses: BalanceExpense[]): Balances {
  const balances: Balances = {}
  const balanceOf = (participantId: string) =>
    (balances[participantId] ??= { paid: 0, paidFor: 0, total: 0 })

  for (const expense of expenses) {
    balanceOf(expense.paidBy.id).paid += expense.amount
    for (const { participantId, amount } of splitExpense(expense))
      balanceOf(participantId).paidFor += amount
  }

  // rounding and add total
  for (const participantId in balances) {
    // add +0 to avoid negative zeros
    balances[participantId].paidFor =
      Math.round(balances[participantId].paidFor) + 0
    balances[participantId].paid = Math.round(balances[participantId].paid) + 0

    balances[participantId].total =
      balances[participantId].paid - balances[participantId].paidFor
  }
  return balances
}

export function getPublicBalances(reimbursements: Reimbursement[]): Balances {
  const balances: Balances = {}
  reimbursements.forEach((reimbursement) => {
    if (!balances[reimbursement.from])
      balances[reimbursement.from] = { paid: 0, paidFor: 0, total: 0 }

    if (!balances[reimbursement.to])
      balances[reimbursement.to] = { paid: 0, paidFor: 0, total: 0 }

    balances[reimbursement.from].paidFor += reimbursement.amount
    balances[reimbursement.from].total -= reimbursement.amount

    balances[reimbursement.to].paid += reimbursement.amount
    balances[reimbursement.to].total += reimbursement.amount
  })
  return balances
}

/**
 * A comparator that is stable across reimbursements.
 * This ensures that a participant executing a suggested reimbursement
 * does not result in completely new repayment suggestions.
 */
function compareBalancesForReimbursements(b1: any, b2: any): number {
  // positive balances come before negative balances
  if (b1.total > 0 && 0 > b2.total) {
    return -1
  } else if (b2.total > 0 && 0 > b1.total) {
    return 1
  }
  // if signs match, sort based on userid
  return b1.participantId < b2.participantId ? -1 : 1
}

export function getSuggestedReimbursements(
  balances: Balances,
): Reimbursement[] {
  const balancesArray = Object.entries(balances)
    .map(([participantId, { total }]) => ({ participantId, total }))
    .filter((b) => b.total !== 0)
  balancesArray.sort(compareBalancesForReimbursements)
  const reimbursements: Reimbursement[] = []
  while (balancesArray.length > 1) {
    const first = balancesArray[0]
    const last = balancesArray[balancesArray.length - 1]
    const amount = first.total + last.total
    if (first.total > -last.total) {
      reimbursements.push({
        from: last.participantId,
        to: first.participantId,
        amount: -last.total,
      })
      first.total = amount
      balancesArray.pop()
    } else {
      reimbursements.push({
        from: last.participantId,
        to: first.participantId,
        amount: first.total,
      })
      last.total = amount
      balancesArray.shift()
    }
  }
  return reimbursements.filter(({ amount }) => Math.round(amount) + 0 !== 0)
}

// Without simplification: everyone pays back the people who paid for them.
// For each expense, each participant owes the payer their share. Debts
// between two people cancel out, leaving at most one payment per pair.
// Recorded payments are expenses too, so they reduce the pair's debt.
export function getDirectReimbursements(
  expenses: BalanceExpense[],
): Reimbursement[] {
  // owed[from][to]: what `from` owes `to`, in cents (not rounded)
  const owed = new Map<string, Map<string, number>>()
  const add = (from: string, to: string, amount: number) => {
    if (!owed.has(from)) owed.set(from, new Map())
    const row = owed.get(from)!
    row.set(to, (row.get(to) ?? 0) + amount)
  }
  for (const expense of expenses) {
    for (const { participantId, amount } of splitExpense(expense))
      if (participantId !== expense.paidBy.id)
        add(participantId, expense.paidBy.id, amount)
  }

  const reimbursements: Reimbursement[] = []
  const seen = new Set<string>()
  owed.forEach((row, a) =>
    row.forEach((_, b) => {
      const key = a < b ? `${a}:${b}` : `${b}:${a}`
      if (seen.has(key)) return
      seen.add(key)
      const net = Math.round(
        (owed.get(a)?.get(b) ?? 0) - (owed.get(b)?.get(a) ?? 0),
      )
      if (net > 0) reimbursements.push({ from: a, to: b, amount: net })
      else if (net < 0) reimbursements.push({ from: b, to: a, amount: -net })
    }),
  )
  return reimbursements.sort(
    (r1, r2) =>
      r2.amount - r1.amount ||
      (r1.from < r2.from ? -1 : r1.from > r2.from ? 1 : 0) ||
      (r1.to < r2.to ? -1 : r1.to > r2.to ? 1 : 0),
  )
}

// The group's suggested payments, following its "Simplify debts" setting
export function getGroupReimbursements(
  group: { simplifyDebts: boolean },
  expenses: BalanceExpense[],
): Reimbursement[] {
  return group.simplifyDebts
    ? getSuggestedReimbursements(getBalances(expenses))
    : getDirectReimbursements(expenses)
}
