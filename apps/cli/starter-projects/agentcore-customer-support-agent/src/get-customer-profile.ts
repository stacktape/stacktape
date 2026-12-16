// Sample data. Read your own customer database here.
const customers: Record<string, { name: string; plan: string; status: string; recentCases: string[] }> = {
  'cust-1001': {
    name: 'Acme Manufacturing',
    plan: 'business',
    status: 'active',
    recentCases: ['Delayed webhook notifications']
  },
  'cust-1002': {
    name: 'Northwind Health',
    plan: 'starter',
    status: 'payment overdue since 1 December',
    recentCases: ['Billing export format change']
  }
};

/** The gateway calls this function with the arguments of the tool as the event. */
export const handler = async ({ customerId }: { customerId: string }) =>
  customers[customerId] ?? { error: `There is no customer with the ID ${customerId}.` };
