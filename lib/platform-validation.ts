import parseTweet from 'twitter-text/dist/parseTweet'
import { validateDestinationContent, type DestinationContent } from './platforms'

export function validateServerDestinationContent(content: DestinationContent): string | null {
  return validateDestinationContent(content, parseTweet)
}
