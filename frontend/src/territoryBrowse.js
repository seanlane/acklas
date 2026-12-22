/** Parent country from `CC-RC` region ids. */
export function parentCountryFromId(territory) {
  return /^[A-Za-z]{2}-/.test(territory || '') ? territory.slice(0, 2).toUpperCase() : null;
}
