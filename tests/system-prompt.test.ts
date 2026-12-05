import { describe, expect, test } from 'bun:test'
import { messagesTransform, systemTransform } from '../plugin/system-prompt'

const log = { log: async () => {} }

describe('plan review prompt scope', () => {
  for (const agent of ['plan', 'build', 'general', 'explore', undefined]) {
    test(`system prompt for ${agent ?? 'unknown'} agent`, async () => {
      const client = { app: log, session: { messages: async () => ({ data: [{ info: { role: 'user', agent } }] }) } }
      const output = { system: ['call plan_exit'] }
      await systemTransform(client, { sessionID: 'ses_test' }, output)
      if (agent === 'plan') {
        expect(output.system.join('\n')).toContain('call the `plan_review` tool')
        expect(output.system[0]).toBe('call plan_review')
      } else {
        expect(output.system).toEqual(['call plan_exit'])
      }
    })

    test(`messages for ${agent ?? 'unknown'} agent`, async () => {
      const output = { messages: [{ info: { role: 'user', agent }, parts: [{ type: 'text', text: 'plan mode: call plan_exit' }] }] }
      await messagesTransform({ app: log }, output)
      if (agent === 'plan') expect(output.messages[0]!.parts[0]!.text).toContain('call the `plan_review` tool')
      else expect(output.messages[0]!.parts[0]!.text).toBe('plan mode: call plan_exit')
    })
  }

  test('does not inject when agent lookup fails', async () => {
    const client = { app: log, session: { messages: async () => { throw new Error('unavailable') } } }
    const output = { system: ['call plan_exit'] }
    await systemTransform(client, { sessionID: 'ses_test' }, output)
    expect(output.system).toEqual(['call plan_exit'])
  })

  test('does not use an older plan message when the latest user has no agent', async () => {
    const client = { app: log, session: { messages: async () => ({ data: [
      { info: { role: 'user', agent: 'plan' } },
      { info: { role: 'user' } },
    ] }) } }
    const output = { system: ['call plan_exit'] }
    await systemTransform(client, { sessionID: 'ses_test' }, output)
    expect(output.system).toEqual(['call plan_exit'])
  })
})
