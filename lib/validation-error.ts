export function formatValidationError(flattened: {
  formErrors: string[]
  fieldErrors: Record<string, string[] | undefined>
}): string {
  const messages: string[] = []

  for (const [field, errors] of Object.entries(flattened.fieldErrors)) {
    for (const message of errors ?? []) {
      messages.push(`${field}: ${message}`)
    }
  }

  messages.push(...flattened.formErrors)

  return messages.length > 0 ? messages.join('; ') : 'Invalid request'
}
