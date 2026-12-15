import { describe, expect, it } from 'vitest'
import { lineCard } from '../../src/main/mocks'
import { countText, isInbox, itemLine, itemPage, mockTitle, observedText, toMocks } from '../../src/shared/mocks'

describe('what the mocks received', () => {
  const raw = { mocks: [
    { repo: 'app', name: 'mailpit', recipe: 'mailpit', url: 'http://mailpit.localhost:8311', running: true, count: 1,
      received: [{ id: 'm1', subject: 'Welcome', to: ['a@b.c'], snippet: 'Hi', view: 'http://mailpit.localhost:8311/view/m1.html' }] },
    { repo: 'app', name: 'payments', recipe: 'http', url: 'http://payments.localhost:8321', running: true,
      received: [{ method: 'POST', path: '/v1/charges', query: 'x=1', status: 402 }, null] },
    { name: 'aws', recipe: 'localstack', running: false, received: [] },
    { nope: true }
  ] }

  it('reads the report and drops what is not a mock', () => {
    const m = toMocks(raw)
    expect(m.map((x) => [x.name, x.count, x.running])).toEqual([['mailpit', 1, true], ['payments', 1, true], ['aws', 0, false]])
    expect(isInbox(m[0])).toBe(true)
    expect(m[0].inbox).toBe('http://mailpit.localhost:8311')
    expect(isInbox(m[1])).toBe(false)
    expect(toMocks(null)).toEqual([])
  })

  it('names each mock as a person would', () => {
    expect(mockTitle({ name: 'mailpit', recipe: 'mailpit' })).toBe('Email')
    expect(mockTitle({ name: 'aws', recipe: 'localstack' })).toBe('AWS')
    expect(mockTitle({ name: 'payments', recipe: 'http' })).toBe('Payments')
    expect(mockTitle({ name: 'billing-api', recipe: 'http' })).toBe('Billing API')
  })

  it('draws a line with no page of its own as a card, its text escaped', () => {
    const card = lineCard({ mock: 'Payments', title: 'POST /v1/<subscriptions>', detail: 'Answered 201', code: 'title' })
    expect(card).toContain('<div class="t c">POST /v1/&lt;subscriptions&gt;</div>')
    expect(card).toContain('<div class="d">Answered 201</div>')
    const said = lineCard({ mock: 'Payments', title: 'Created a subscription · Payments answered OK', detail: 'POST /v1/subscriptions · 201', code: 'detail' })
    expect(said).toContain('<div class="t">Created a subscription · Payments answered OK</div>')
    expect(said).toContain('<div class="d c">POST /v1/subscriptions · 201</div>')
    expect(lineCard({ mock: 'aws', title: 'sqs SendMessage' })).not.toContain('class="d"')
  })

  it("treats the repository's own mail catcher as email, with its inbox", () => {
    const [hog] = toMocks({ mocks: [{ name: 'mail', recipe: 'service', url: 'http://mail.localhost:8311', inbox: 'http://mail.localhost:8311',
      running: true, received: [{ id: 'a1', subject: 'Your code', to: ['a@b.c'] }] }] })
    expect(isInbox(hog)).toBe(true)
    expect(mockTitle(hog)).toBe('Email')
    expect(countText(hog)).toBe('1 email')
    expect(itemLine(hog, hog.received[0])).toEqual({ title: 'Your code', detail: 'To a@b.c' })
    expect(itemPage(hog.received[0])).toBeNull()
    const [own] = toMocks({ mocks: [{ name: 'ldap', recipe: 'service', running: true, received: [] }] })
    expect([isInbox(own), mockTitle(own), countText(own)]).toEqual([false, 'Ldap', '0 requests'])
  })

  it('counts what each mock received in its own words', () => {
    expect([countText({ recipe: 'mailpit', count: 1 }), countText({ recipe: 'http', count: 2 }), countText({ recipe: 'localstack', count: 0 })])
      .toEqual(['1 email', '2 requests', '0 calls'])
  })

  it('says each thing in a line, and what you saw in a sentence', () => {
    const [mail, http] = toMocks(raw)
    expect(itemLine(mail, mail.received[0])).toEqual({ title: 'Welcome', detail: 'To a@b.c · Hi' })
    expect(observedText(mail, mail.received[0])).toBe('It sent an email to a@b.c: "Welcome".')
    expect(itemPage(mail.received[0])).toBe('http://mailpit.localhost:8311/view/m1.html')
    expect(itemLine(http, http.received[0])).toEqual({ title: 'Tried to create a charge · Payments answered 402', detail: 'POST /v1/charges?x=1 · 402', code: 'detail' })
    expect(observedText(http, http.received[0])).toBe('It tried to create a charge (POST /v1/charges?x=1), and Payments answered 402.')
    const aws = { recipe: 'localstack', name: 'aws' }
    expect(itemLine(aws, { service: 'sqs', operation: 'SendMessage', status: 200 })).toEqual({ title: 'Sent a message · SQS answered OK', detail: 'sqs SendMessage · 200', code: 'detail' })
    expect(observedText(aws, { service: 's3', operation: 'PutObject', status: 200 })).toBe('It put an object (s3 PutObject), and S3 answered OK (200).')
    expect(itemLine(aws, { service: 's3', operation: 'ListBuckets', status: 200 }).title).toBe('Listed buckets · S3 answered OK')
    expect(itemLine(aws, { service: 'sqs', operation: 'ReceiveMessage', status: 200, times: 24 }).detail).toBe('sqs ReceiveMessage · 200 · 24 times')
    const k8s = { recipe: 'k3s', name: 'k3s' }
    expect(itemLine(k8s, { kind: 'Deployment', namespace: 'default', name: 'web' })).toEqual({ title: 'Deployment web', detail: 'In default', code: 'title' })
    expect(observedText({ recipe: 'oidc', name: 'oidc' }, { call: 'token', url: '/default/token' })).toBe('It made a token call to the sign-in provider.')
  })

  it('leads a request with what happened when its path or operation says it plainly', () => {
    const pay = { recipe: 'http', name: 'payments' }
    const line = (it: Record<string, unknown>) => itemLine(pay, it)
    expect(line({ method: 'POST', path: '/v1/subscriptions', status: 201 })).toEqual({ title: 'Created a subscription · Payments answered OK', detail: 'POST /v1/subscriptions · 201', code: 'detail' })
    expect(observedText(pay, { method: 'POST', path: '/v1/subscriptions', status: 201 })).toBe('It created a subscription (POST /v1/subscriptions), and Payments answered OK (201).')
    expect(line({ method: 'GET', path: '/api/invoices', status: 200 }).title).toBe('Listed invoices · Payments answered OK')
    expect(line({ method: 'GET', path: '/v1/customers/cus_42', status: 200 }).title).toBe('Looked up a customer · Payments answered OK')
    expect(line({ method: 'DELETE', path: '/v1/subscriptions/sub_9', status: 204 }).title).toBe('Deleted a subscription · Payments answered OK')
    expect(line({ method: 'PATCH', path: '/v1/addresses/7', status: 500 }).title).toBe('Tried to update an address · Payments answered 500')
    expect(line({ method: 'POST', path: '/v1/entries' }).title).toBe('Created an entry · Payments got it')
    // Nothing plain to say: the request itself leads, as sent.
    expect(line({ method: 'POST', path: '/v1/subscriptions/sub_9/cancel', status: 200 })).toEqual({ title: 'POST /v1/subscriptions/sub_9/cancel', detail: 'Answered 200', code: 'title' })
    expect(line({ method: 'GET', path: '/health', status: 200 }).code).toBe('title')
    expect(line({ method: 'POST', path: '/v1/status', status: 200 }).code).toBe('title')
    expect(observedText(pay, { method: 'GET', path: '/health', status: 200 })).toBe('It sent GET /health to Payments, which answered 200.')
    expect(itemLine({ recipe: 'localstack', name: 'aws' }, { service: 'sqs', operation: 'Purge', status: 200 }).code).toBe('title')
  })
})
