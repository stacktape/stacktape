/** Names the run, so the numbering at its end knows which pictures it just took. Workers inherit the variable. */
export default function setup() {
  process.env.SWEEP_RUN = String(Date.now());
}
