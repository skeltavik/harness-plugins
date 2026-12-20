// Synthetic responses only. A successful turn precedes the first empty response.
export function incident() {
  return ['stop', ...Array(249).fill('length'), ...Array(564).fill('error')];
}
