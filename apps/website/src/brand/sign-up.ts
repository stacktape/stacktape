/**
 * The Console's sign-up page, tagged with the place on the website the visitor came from (`home-hero`, `header`,
 * `pricing`), so sign-ups can be counted per place.
 */
export const signUpHref = (place: string) =>
  `https://console.stacktape.com/sign-up?utm_source=website&utm_content=${place}`;
