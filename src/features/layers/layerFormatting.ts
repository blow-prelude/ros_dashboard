export function formatOpacity(value: number) {
  return `${Math.round(value * 100)}%`;
}

export function formatPixels(value: number) {
  return `${value.toFixed(1)} px`;
}
