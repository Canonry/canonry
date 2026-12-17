import { expect, it } from 'vitest'
import { shellQuote } from '@canonry/canonry-contracts'
import { shellWords } from './helpers/shell-words.js'

// The printed-fix tests split each printed command with this helper before
// running it through the CLI, so it must read a shell-quoted name back as sh
// does. shellQuote writes a quote inside a name as '\''.
it.each(["it's", 'acme site', '$HOME x', 'café', 'a"b', 'back\\slash', "it's \"quoted\" $HOME"])('reads the shell-quoted name %s back as sh does', (name) => {
  expect(shellWords(`canonry schedule set ${shellQuote(name)} --kind traffic-sync`))
    .toEqual(['canonry', 'schedule', 'set', name, '--kind', 'traffic-sync'])
})

it('keeps a backslash in double quotes unless it escapes one of $ ` " \\', () => {
  expect(shellWords('echo "a\\"b" "c\\d" e\\ f')).toEqual(['echo', 'a"b', 'c\\d', 'e f'])
})
