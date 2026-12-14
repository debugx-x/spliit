import {
  BalanceExpense,
  getBalances,
  getDirectReimbursements,
  getGroupReimbursements,
  getSuggestedReimbursements,
  splitExpense,
} from './balances'

// Amounts in cents. `shares` as stored: ×100 for shares and percentages
// (basis points), cents for BY_AMOUNT.
const expense = (
  paidBy: string,
  amount: number,
  paidFor: (string | [string, number])[],
  splitMode: BalanceExpense['splitMode'] = 'EVENLY',
): BalanceExpense => ({
  amount,
  splitMode,
  paidBy: { id: paidBy },
  paidFor: paidFor.map((p) =>
    typeof p === 'string'
      ? { participant: { id: p }, shares: 100 }
      : { participant: { id: p[0] }, shares: p[1] },
  ),
})

// Priya pays $90 for dinner for three; Alex pays a $60 taxi for himself and
// Sam
const dinner = expense('priya', 9000, ['priya', 'alex', 'sam'])
const taxi = expense('alex', 6000, ['alex', 'sam'])

describe('splitExpense', () => {
  it('splits evenly, the last person taking the remainder', () => {
    const shares = splitExpense(expense('a', 1000, ['a', 'b', 'c']))
    expect(shares.map((s) => s.participantId)).toEqual(['a', 'b', 'c'])
    expect(shares[0].amount).toBe(1000 / 3)
    expect(shares[1].amount).toBe(1000 / 3)
    expect(shares.reduce((sum, s) => sum + s.amount, 0)).toBe(1000)
  })

  it('splits by shares, percentage and amount', () => {
    const amounts = (e: BalanceExpense) => splitExpense(e).map((s) => s.amount)
    expect(
      amounts(
        expense(
          'a',
          900,
          [
            ['a', 100],
            ['b', 200],
          ],
          'BY_SHARES',
        ),
      ),
    ).toEqual([300, 600])
    expect(
      amounts(
        expense(
          'a',
          1000,
          [
            ['a', 2500],
            ['b', 7500],
          ],
          'BY_PERCENTAGE',
        ),
      ),
    ).toEqual([250, 750])
    expect(
      amounts(
        expense(
          'a',
          1000,
          [
            ['a', 400],
            ['b', 600],
          ],
          'BY_AMOUNT',
        ),
      ),
    ).toEqual([400, 600])
  })
})

describe('getBalances', () => {
  it('is what each person paid minus their share', () => {
    expect(getBalances([dinner, taxi])).toEqual({
      priya: { paid: 9000, paidFor: 3000, total: 6000 },
      alex: { paid: 6000, paidFor: 6000, total: 0 },
      sam: { paid: 0, paidFor: 6000, total: -6000 },
    })
  })
})

describe('simplified vs direct payments', () => {
  it('simplified: as few payments as possible, across people', () => {
    expect(getSuggestedReimbursements(getBalances([dinner, taxi]))).toEqual([
      { from: 'sam', to: 'priya', amount: 6000 },
    ])
  })

  it('direct: everyone pays back whoever paid for them', () => {
    expect(getDirectReimbursements([dinner, taxi])).toEqual([
      { from: 'alex', to: 'priya', amount: 3000 },
      { from: 'sam', to: 'alex', amount: 3000 },
      { from: 'sam', to: 'priya', amount: 3000 },
    ])
  })

  it('nets what two people owe each other', () => {
    const lunch = expense('a', 4000, ['a', 'b'])
    const coffee = expense('b', 1000, ['a', 'b'])
    expect(getDirectReimbursements([lunch, coffee])).toEqual([
      { from: 'b', to: 'a', amount: 1500 },
    ])
    expect(
      getDirectReimbursements([lunch, expense('b', 4000, ['a', 'b'])]),
    ).toEqual([])
  })

  it('counts recorded payments against that pair only', () => {
    // Sam pays Alex back for the taxi
    const payment = expense('sam', 3000, ['alex'])
    expect(getDirectReimbursements([dinner, taxi, payment])).toEqual([
      { from: 'alex', to: 'priya', amount: 3000 },
      { from: 'sam', to: 'priya', amount: 3000 },
    ])
  })

  it('leaves everyone with the same total either way', () => {
    const expenses = [
      dinner,
      taxi,
      expense('maya', 12345, ['priya', 'alex', 'sam', 'maya']),
      expense(
        'sam',
        777,
        [
          ['alex', 100],
          ['maya', 300],
        ],
        'BY_SHARES',
      ),
      expense(
        'alex',
        5000,
        [
          ['priya', 1500],
          ['maya', 3500],
        ],
        'BY_AMOUNT',
      ),
      expense('priya', 2000, ['sam']),
    ]
    const totals = (rs: { from: string; to: string; amount: number }[]) => {
      const t: Record<string, number> = {}
      for (const { from, to, amount } of rs) {
        t[from] = (t[from] ?? 0) - amount
        t[to] = (t[to] ?? 0) + amount
      }
      return t
    }
    const direct = totals(getDirectReimbursements(expenses))
    // Rounded per pair, so allow a cent per other person
    for (const [id, { total }] of Object.entries(getBalances(expenses)))
      expect(Math.abs((direct[id] ?? 0) - total)).toBeLessThanOrEqual(3)
  })
})

describe('getGroupReimbursements', () => {
  it("follows the group's setting", () => {
    expect(
      getGroupReimbursements({ simplifyDebts: true }, [dinner, taxi]),
    ).toHaveLength(1)
    expect(
      getGroupReimbursements({ simplifyDebts: false }, [dinner, taxi]),
    ).toHaveLength(3)
  })
})
