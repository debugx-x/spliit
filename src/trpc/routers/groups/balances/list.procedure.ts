import { getGroupExpenses } from '@/lib/api'
import { getGroupReimbursements, getPublicBalances } from '@/lib/balances'
import { prisma } from '@/lib/prisma'
import { memberProcedure } from '@/trpc/init'

export const listGroupBalancesProcedure = memberProcedure.query(
  async ({ input: { groupId } }) => {
    const group = await prisma.group.findUniqueOrThrow({
      where: { id: groupId },
      select: { simplifyDebts: true },
    })
    const expenses = await getGroupExpenses(groupId)
    const reimbursements = getGroupReimbursements(group, expenses)
    const publicBalances = getPublicBalances(reimbursements)

    return {
      balances: publicBalances,
      reimbursements,
      simplifyDebts: group.simplifyDebts,
    }
  },
)
