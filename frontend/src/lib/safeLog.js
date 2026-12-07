export function logSafeError(message, error) {
  const status = error?.response?.status
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    console.error(`${message} (HTTP ${status})`)
    return
  }

  console.error(message)
}
