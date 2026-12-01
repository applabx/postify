import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatValidationError } from '../lib/validation-error'

test('formatValidationError formats field errors', () => {
  const result = formatValidationError({
    formErrors: [],
    fieldErrors: { text: ['Text is required'] },
  })
  assert.equal(result, 'text: Text is required')
})

test('formatValidationError formats form errors', () => {
  const result = formatValidationError({
    formErrors: ['Something went wrong'],
    fieldErrors: {},
  })
  assert.equal(result, 'Something went wrong')
})

test('formatValidationError combines field and form errors', () => {
  const result = formatValidationError({
    formErrors: ['Something went wrong'],
    fieldErrors: {
      text: ['Text is required'],
      targets: ['Select at least one account'],
    },
  })
  assert.equal(result, 'text: Text is required; targets: Select at least one account; Something went wrong')
})

test('formatValidationError returns a fallback when there are no messages', () => {
  const result = formatValidationError({ formErrors: [], fieldErrors: {} })
  assert.equal(result, 'Invalid request')
})
