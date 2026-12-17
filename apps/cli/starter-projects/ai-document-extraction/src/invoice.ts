import { z } from 'zod';

/**
 * What the model reads from each document. Change this schema to extract something else, such as a contract, a receipt
 * or a CV. The descriptions are part of what the model sees.
 */
export const invoiceSchema = z.object({
  vendor: z.string().nullable().describe('Name of the company that issued the invoice'),
  invoiceNumber: z.string().nullable(),
  issueDate: z.string().nullable().describe('YYYY-MM-DD'),
  dueDate: z.string().nullable().describe('YYYY-MM-DD'),
  currency: z.string().nullable().describe('ISO 4217 code, for example EUR'),
  total: z.number().nullable().describe('Amount to pay, including tax'),
  lineItems: z.array(
    z.object({
      description: z.string(),
      quantity: z.number().nullable(),
      amount: z.number().nullable().describe('Total of the line')
    })
  )
});

export type Invoice = z.infer<typeof invoiceSchema>;
