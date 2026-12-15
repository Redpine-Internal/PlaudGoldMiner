/** Correspondência conservadora. A publicação exige também uma origem comum. */
export function opportunityIdentity(item: { title: string; type: string; pain: string }) {
  return JSON.stringify([item.title, item.type, item.pain].map(value =>
    value.trim().toLowerCase().replace(/\s+/g, ' ')));
}
