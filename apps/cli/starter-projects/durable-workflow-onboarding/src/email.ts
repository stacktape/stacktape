export type Email = {
  to: string;
  subject: string;
  text: string;
  /** Lets the provider drop a second send of the same email, for example when a step is retried. */
  idempotencyKey: string;
};

/**
 * A fake email sender that only logs the recipient and subject, because the text can hold a callback ID. Replace it
 * with your provider (SES, Resend, Postmark) and pass `idempotencyKey` to it, so a retried step does not send the same
 * email twice.
 */
export const sendEmail = async (email: Email) => {
  console.info(JSON.stringify({ message: 'Sending email', to: email.to, subject: email.subject }));
  return { sent: true };
};
