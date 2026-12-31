// The stand-in Cloudera AI Workbench (expedition-standin.ts, F28 slice 09): HTTPS on 127.0.0.1 with a throwaway
// authority, one key, the specification's paths and field names, runs that move only when a test says so, the
// controls later tests use (refuse the key, answer slowly, not a workbench, redirect, fail), and a record of every
// request that never holds the key. Also the developer's stand-in (dev/expedition-standin.ts), started by plain
// `node`, and a check that no app file imports either.
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import type { IncomingHttpHeaders } from 'node:http'
import { request } from 'node:https'
import { type AddressInfo, createServer } from 'node:net'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { type ExpeditionStandin, newCertificates, projectPath, startExpeditionStandin } from './expedition-standin'

const KEY = 'fake-standin-key-0001'

interface Reply {
  body: Buffer
  headers: IncomingHttpHeaders
  json: () => any
  status: number
  text: string
}

interface CallOptions {
  body?: Buffer | string
  /** Trust this authority (default: the stand-in's). `null` trusts only the system's. */
  ca?: null | string
  contentType?: string
  key?: null | string
  timeout?: number
}

/** One HTTPS request as Electron main will make one: the authority given as `ca`, the key as a bearer header. */
function call(standin: ExpeditionStandin, method: string, target: string, options: CallOptions = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const key = options.key === undefined ? KEY : options.key
    const headers: Record<string, string> = { accept: 'application/json' }

    if (key !== null) {
      headers.authorization = `Bearer ${key}`
    }

    if (options.body !== undefined) {
      headers['content-type'] = options.contentType ?? 'application/json'
    }

    const req = request(
      `${standin.url}${target}`,
      {
        ...(options.ca === null ? {} : { ca: options.ca ?? standin.ca }),
        headers,
        method,
        timeout: options.timeout ?? 5000
      },
      res => {
        const chunks: Buffer[] = []

        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const body = Buffer.concat(chunks)
          const text = body.toString('utf8')

          resolve({ body, headers: res.headers, json: () => JSON.parse(text), status: res.statusCode ?? 0, text })
        })
      }
    )

    req.on('timeout', () => req.destroy(new Error('timed out')))
    req.on('error', reject)
    req.end(options.body)
  })
}

const jsonCall = (standin: ExpeditionStandin, method: string, target: string, value: unknown) =>
  call(standin, method, target, { body: JSON.stringify(value) })

/** A multipart body as a browser or undici writes one: each part's name is the path in the project. */
async function multipart(files: Record<string, string>): Promise<{ body: Buffer; contentType: string }> {
  const form = new FormData()

  for (const [name, content] of Object.entries(files)) {
    form.append(name, new Blob([content]), path.posix.basename(name))
  }

  const encoded = new Request('http://multipart.invalid/', { body: form, method: 'POST' })

  return { body: Buffer.from(await encoded.arrayBuffer()), contentType: encoded.headers.get('content-type') ?? '' }
}

const open: ExpeditionStandin[] = []

async function standin(options: Parameters<typeof startExpeditionStandin>[0] = {}): Promise<ExpeditionStandin> {
  const started = await startExpeditionStandin({ key: KEY, ...options })

  open.push(started)

  return started
}

afterEach(async () => {
  for (const started of open.splice(0)) {
    await started.close()
  }
})

describe('the stand-in workbench', () => {
  it('answers a project list over HTTPS to the key, with a certificate only its own authority signs', async () => {
    const workbench = await standin()

    expect(workbench.url).toBe(`https://127.0.0.1:${workbench.port}`)
    expect(workbench.ca).toMatch(/^-----BEGIN CERTIFICATE-----\n/)

    const reply = await call(workbench, 'GET', '/api/v2/projects')

    expect(reply.status).toBe(200)
    expect(reply.headers['content-type']).toBe('application/json')

    const { next_page_token, projects } = reply.json()

    expect(next_page_token).toBe('')
    expect(projects.map((project: { name: string }) => project.name)).toEqual(['Pipelines', 'Shared results'])
    expect(projects[0]).toMatchObject({
      creation_status: 'success',
      default_engine_type: 'ml_runtime',
      owner: { username: 'researcher1' },
      permissions: { admin: true, business_user: false, operator: false, read: true, write: true }
    })
    expect(projects[0].id).toMatch(/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/)
    expect(projects[1].permissions).toMatchObject({ read: true, write: false })

    const one = await call(workbench, 'GET', `/api/v2/projects/${projects[1].id}`)

    expect(one.json().name).toBe('Shared results')

    // The system's authorities do not know the throwaway one.
    await expect(call(workbench, 'GET', '/api/v2/projects', { ca: null })).rejects.toThrow(
      /certificate|self.signed|issuer/i
    )
  })

  it('answers 401 with no key or a wrong key, and records each request without the key', async () => {
    const workbench = await standin()

    const none = await call(workbench, 'GET', '/api/v2/projects', { key: null })
    const wrong = await call(workbench, 'GET', '/api/v2/projects', { key: 'not-the-key' })

    expect(none.status).toBe(401)
    expect(wrong.status).toBe(401)
    expect(wrong.json()).toMatchObject({ code: 16, details: [], message: 'invalid API key' })

    await call(workbench, 'GET', '/api/v2/projects?page_size=1')

    expect(workbench.requests.map(r => [r.method, r.path, r.keySent, r.keyMatched, r.status])).toEqual([
      ['GET', '/api/v2/projects', false, false, 401],
      ['GET', '/api/v2/projects', true, false, 401],
      ['GET', '/api/v2/projects', true, true, 200]
    ])
    expect(workbench.requests[2]?.query).toEqual({ page_size: '1' })
    expect(workbench.requests[2]?.headers.authorization).toBeUndefined()
    expect(JSON.stringify(workbench.requests)).not.toContain(KEY)
    expect(JSON.stringify(workbench.requests)).not.toContain('not-the-key')
  })

  it('validates the key for an audience, and names its user', async () => {
    const workbench = await standin()

    const valid = await jsonCall(workbench, 'POST', '/api/v2/auth/validate_key', { audience: 'API' })
    const other = await jsonCall(workbench, 'POST', '/api/v2/auth/validate_key', { audience: 'Other' })

    expect(valid.json()).toEqual({ message: '', username: 'researcher1', valid: true })
    expect(other.json()).toMatchObject({ username: '', valid: false })

    // A key made without the audience "API": validate_key says so, every other call is refused.
    const narrow = await standin({ audiences: ['Something else'] })

    expect((await jsonCall(narrow, 'POST', '/api/v2/auth/validate_key', { audience: 'API' })).json().valid).toBe(false)
    expect((await call(narrow, 'GET', '/api/v2/projects')).status).toBe(401)
    expect((await jsonCall(workbench, 'POST', '/api/v2/auth/validate_key', { audience: 'API' })).status).toBe(200)
    expect((await call(workbench, 'POST', '/api/v2/auth/validate_key', { key: 'wrong' })).status).toBe(401)
  })

  it('pages, filters and sorts a list as the specification says', async () => {
    const workbench = await standin()

    workbench.addProject({ name: 'Archive' })

    const first = (await call(workbench, 'GET', '/api/v2/projects?page_size=2&sort=%2Bname')).json()

    expect(first.projects.map((p: { name: string }) => p.name)).toEqual(['Archive', 'Pipelines'])
    expect(first.next_page_token).not.toBe('')

    const second = (
      await call(workbench, 'GET', `/api/v2/projects?page_size=2&sort=%2Bname&page_token=${first.next_page_token}`)
    ).json()

    expect(second.projects.map((p: { name: string }) => p.name)).toEqual(['Shared results'])
    expect(second.next_page_token).toBe('')

    const filter = encodeURIComponent(JSON.stringify({ name: 'pipe' }))
    const found = (await call(workbench, 'GET', `/api/v2/projects?search_filter=${filter}`)).json()

    expect(found.projects.map((p: { name: string }) => p.name)).toEqual(['Pipelines'])
    expect((await call(workbench, 'GET', '/api/v2/projects?search_filter=nope')).status).toBe(400)
  })

  describe('test controls', () => {
    it('refuses the right key while told to, then takes it again', async () => {
      const workbench = await standin()

      workbench.refuseKey()
      expect((await call(workbench, 'GET', '/api/v2/projects')).status).toBe(401)
      workbench.refuseKey(false)
      expect((await call(workbench, 'GET', '/api/v2/projects')).status).toBe(200)
    })

    it('answers slowly, or never, so a client times out; at once again after a reset', async () => {
      const workbench = await standin()

      workbench.answerSlowly(60_000)
      await expect(call(workbench, 'GET', '/api/v2/projects', { timeout: 150 })).rejects.toThrow('timed out')
      expect(workbench.requests.at(-1)?.status).toBe(0)

      workbench.answerSlowly(Infinity, { only: '/api/v2/jobs' })
      await expect(call(workbench, 'GET', '/api/v2/jobs', { timeout: 150 })).rejects.toThrow('timed out')
      expect((await call(workbench, 'GET', '/api/v2/projects')).status).toBe(200)

      workbench.resetControls()
      expect((await call(workbench, 'GET', '/api/v2/jobs')).status).toBe(200)
    })

    it('answers a page that is not a workbench', async () => {
      const workbench = await standin()

      workbench.answerNotAWorkbench()

      const reply = await call(workbench, 'GET', '/api/v2/projects')

      expect(reply.status).toBe(200)
      expect(reply.headers['content-type']).toMatch(/^text\/html/)
      expect(reply.text).toMatch(/^<!DOCTYPE html>/)
    })

    it('redirects to another host, keeping the path and the query', async () => {
      const workbench = await standin()

      workbench.redirectTo('https://elsewhere.example.invalid/')

      const reply = await call(workbench, 'GET', '/api/v2/projects?page_size=1')

      expect(reply.status).toBe(302)
      expect(reply.headers.location).toBe('https://elsewhere.example.invalid/api/v2/projects?page_size=1')
    })

    it('fails with a chosen status, for every call or for one path', async () => {
      const workbench = await standin()

      workbench.failWith(503)

      const reply = await call(workbench, 'GET', '/api/v2/projects')

      expect(reply.status).toBe(503)
      expect(reply.json()).toMatchObject({ code: 14, message: 'Service Unavailable' })

      workbench.failWith(403, 'not permitted', { only: '/api/v2/jobs' })
      expect((await call(workbench, 'GET', '/api/v2/jobs')).json()).toMatchObject({ code: 7, message: 'not permitted' })
      expect((await call(workbench, 'GET', '/api/v2/projects')).status).toBe(200)
    })
  })

  it('uploads, lists, downloads, renames and deletes files in a project', async () => {
    const workbench = await standin()
    const project = workbench.projectNamed('Pipelines').id
    const files = `/api/v2/projects/${project}/files`
    const upload = await multipart({ 'data/in.csv': 'a,b\n1,2\n', 'data/more/notes.txt': 'notes' })

    const uploaded = await call(workbench, 'POST', files, { body: upload.body, contentType: upload.contentType })

    expect(uploaded.status).toBe(200)
    expect(workbench.requests.at(-1)?.parts).toEqual([
      { name: 'data/in.csv', size: 8 },
      { name: 'data/more/notes.txt', size: 5 }
    ])

    // One directory at a time, paths relative to the project's root, sizes as strings.
    const root = (await call(workbench, 'GET', `${files}/.`)).json()

    expect(root.files).toEqual([
      { is_dir: false, path: 'README.md', file_size: '72' },
      { is_dir: true, path: 'data' },
      { is_dir: true, path: 'scripts' }
    ])
    expect((await call(workbench, 'GET', `${files}/data`)).json().files).toEqual([
      { file_size: '8', is_dir: false, path: 'data/in.csv' },
      { is_dir: true, path: 'data/more' }
    ])

    const downloaded = await call(workbench, 'POST', `${files}/data%2Fin.csv:download`)

    expect(downloaded.status).toBe(200)
    expect(downloaded.text).toBe('a,b\n1,2\n')

    // A rename moves into another folder (the trash), making the folders on the way.
    const renamed = await jsonCall(workbench, 'PATCH', `${files}/data/in.csv`, { path: '.athena/trash/in.csv' })

    expect(renamed.json()).toEqual({ file_size: '8', is_dir: false, path: '.athena/trash/in.csv' })
    expect(workbench.readFile(project, '.athena/trash/in.csv')?.toString()).toBe('a,b\n1,2\n')
    expect((await call(workbench, 'POST', `${files}/data/in.csv:download`)).status).toBe(404)
    expect((await jsonCall(workbench, 'PATCH', `${files}/README.md`, { path: 'scripts/hello.py' })).status).toBe(400)

    // A delete takes a whole directory.
    expect((await call(workbench, 'DELETE', `${files}/data`)).status).toBe(200)
    expect(workbench.paths(project)).toEqual([
      '.athena/',
      '.athena/trash/',
      '.athena/trash/in.csv',
      'README.md',
      'scripts/',
      'scripts/hello.py'
    ])
    expect((await call(workbench, 'GET', `${files}/data`)).status).toBe(404)
    expect((await call(workbench, 'GET', `${files}/..%2Fetc`)).status).toBe(400)

    // A project the user may only read refuses a change.
    const shared = workbench.projectNamed('Shared results').id

    const refused = await call(workbench, 'POST', `/api/v2/projects/${shared}/files`, {
      body: upload.body,
      contentType: upload.contentType
    })

    expect(refused.status).toBe(403)
    expect((await call(workbench, 'DELETE', `/api/v2/projects/${shared}/files/results`)).status).toBe(403)
  })

  it('creates a job, runs it, and reports the run as the test moves it, with an output file beside a wrapper', async () => {
    let clock = Date.parse('2026-12-12T10:00:00Z')
    const workbench = await standin({ now: () => clock })
    const project = workbench.projectNamed('Pipelines').id
    const jobs = `/api/v2/projects/${project}/jobs`

    workbench.writeFile(project, '.athena/runs/job1/run.py', '# wrapper\n')

    const created = await jsonCall(workbench, 'POST', jobs, {
      cpu: 2,
      memory: 8,
      name: 'Nightly load',
      runtime_identifier: workbench.runtimes[0]?.image_identifier,
      script: '.athena/runs/job1/run.py'
    })

    expect(created.status).toBe(200)

    const job = created.json()

    expect(job).toMatchObject({ cpu: 2, memory: 8, name: 'Nightly load', timeout: '0', type: 'manual' })
    expect(job.project.public_identifier).toBe(project)
    expect(workbench.requests.at(-1)?.body).toContain('"name":"Nightly load"')
    expect((await call(workbench, 'GET', `${jobs}/${job.id}`)).json().id).toBe(job.id)
    expect((await call(workbench, 'GET', jobs)).json().jobs.map((j: { id: string }) => j.id)).toEqual([job.id])
    expect((await call(workbench, 'GET', '/api/v2/jobs')).json().jobs.map((j: { id: string }) => j.id)).toEqual([
      job.id
    ])

    const run = (await jsonCall(workbench, 'POST', `${jobs}/${job.id}/runs`, { arguments: '--day 2026-12-11' })).json()

    expect(run).toMatchObject({
      arguments: '--day 2026-12-11',
      cpu: 2,
      created_at: '2026-12-12T10:00:00.000Z',
      job_id: job.id,
      project_id: project,
      status: 'ENGINE_SCHEDULING'
    })
    expect(run.finished_at).toBeUndefined()

    clock += 60_000
    workbench.advanceRun(run.id, 'ENGINE_RUNNING')
    expect((await call(workbench, 'GET', `${jobs}/${job.id}/runs/${run.id}`)).json()).toMatchObject({
      running_at: '2026-12-12T10:01:00.000Z',
      status: 'ENGINE_RUNNING'
    })

    clock += 60_000

    const finished = workbench.finishRun(run.id, 'ENGINE_FAILED', {
      failureReason: 'Script exited with code 1',
      output: 'Traceback: no such table\n'
    })

    expect(finished.outputFile).toBe(`.athena/runs/job1/${run.id}.log`)

    const read = (await call(workbench, 'GET', `${jobs}/${job.id}/runs/${run.id}`)).json()

    expect(read).toMatchObject({ finished_at: '2026-12-12T10:02:00.000Z', status: 'ENGINE_FAILED' })
    expect(
      (await call(workbench, 'POST', `/api/v2/projects/${project}/files/${finished.outputFile}:download`)).text
    ).toBe('Traceback: no such table\n')

    const listed = (
      await call(workbench, 'GET', `${jobs}/${job.id}/runs?search_filter=${encodeURIComponent('{"status":"failed"}')}`)
    ).json()

    expect(listed.job_runs.map((r: { id: string }) => r.id)).toEqual([run.id])

    const executions = (await call(workbench, 'GET', '/api/v2/workloads/executions')).json()

    expect(executions.executions).toEqual([
      expect.objectContaining({
        end_time: '2026-12-12T10:02:00.000Z',
        failure_reason: 'Script exited with code 1',
        status: 'failed'
      })
    ])
    expect(executions.workloads).toEqual([
      expect.objectContaining({ workload_name: 'Nightly load', workload_type: 'job' })
    ])

    // Stop: a run that has not ended moves to ENGINE_STOPPED; one that has ended stays as it is.
    const second = (await jsonCall(workbench, 'POST', `${jobs}/${job.id}/runs`, {})).json()
    const stopped = await call(workbench, 'POST', `${jobs}/${job.id}/runs/${second.id}:stop`)

    expect(stopped.json().status).toBe('ENGINE_STOPPED')
    expect((await call(workbench, 'POST', `${jobs}/${job.id}/runs/${run.id}:stop`)).json().status).toBe('ENGINE_FAILED')

    // A script that is not a wrapper gets no output file.
    const plain = workbench.addJob(project, { name: 'Plain', script: 'scripts/hello.py' })
    const plainRun = workbench.startRun(plain.id)

    expect(workbench.finishRun(plainRun.id, 'ENGINE_SUCCEEDED', { output: 'hello' }).outputFile).toBeUndefined()
  })

  it('changes and deletes a job, and keeps a schedule with its time zone apart from a parent job', async () => {
    const workbench = await standin()
    const project = workbench.projectNamed('Pipelines').id
    const jobs = `/api/v2/projects/${project}/jobs`

    const job = (
      await jsonCall(workbench, 'POST', jobs, { name: 'Daily', schedule: '0 6 * * *', script: 'scripts/hello.py' })
    ).json()

    // The specification's default time zone, when the request names none.
    expect(job).toMatchObject({ schedule: '0 6 * * *', timezone: 'America/Los_Angeles', type: 'cron' })

    const changed = (
      await jsonCall(workbench, 'PATCH', `${jobs}/${job.id}`, { memory: 16, timezone: 'America/Toronto' })
    ).json()

    expect(changed).toMatchObject({ memory: 16, name: 'Daily', schedule: '0 6 * * *', timezone: 'America/Toronto' })

    const both = await jsonCall(workbench, 'POST', jobs, {
      name: 'After',
      parent_job_id: job.id,
      schedule: '0 7 * * *',
      script: 'scripts/hello.py'
    })

    expect(both.status).toBe(400)

    const after = (
      await jsonCall(workbench, 'POST', jobs, { name: 'After', parent_job_id: job.id, script: 'scripts/hello.py' })
    ).json()

    expect(after).toMatchObject({ parent_id: job.id, type: 'dependent' })
    expect((await jsonCall(workbench, 'POST', jobs, { name: 'No script' })).status).toBe(400)
    expect((await call(workbench, 'DELETE', `${jobs}/${job.id}`)).status).toBe(200)
    expect((await call(workbench, 'GET', `${jobs}/${job.id}`)).status).toBe(404)

    // A project the user may only read refuses a new job.
    const shared = workbench.projectNamed('Shared results').id

    expect(
      (await jsonCall(workbench, 'POST', `/api/v2/projects/${shared}/jobs`, { name: 'x', script: 'y' })).status
    ).toBe(403)
  })

  it('lists the profiles, runtimes, quota and the user’s keys with the specification’s field names', async () => {
    const workbench = await standin()

    expect((await call(workbench, 'GET', '/api/v2/cpuprofiles')).json().cpu_resource_profiles[0]).toEqual({
      cpu: 1,
      id: 1,
      memory: 2,
      resource_group_id: 0
    })
    expect((await call(workbench, 'GET', '/api/v2/nodelabels')).json().accelerator_node_label[0]).toMatchObject({
      label_value: 'NVIDIA-A10',
      max_gpu_per_workload: '1'
    })
    expect((await call(workbench, 'GET', '/api/v2/runtimes')).json().runtimes[0]).toMatchObject({
      kernel: 'Python 3.11'
    })
    expect((await call(workbench, 'GET', '/api/v2/usersquota')).json().user_quota[0]).toMatchObject({
      quota_configured: { cpu: '8', memory: '32', nvidia_gpu: '1' },
      user: { user_name: 'researcher1' }
    })

    const keys = (await call(workbench, 'GET', '/api/v2/users/researcher1/v2_keys')).json().keys

    expect(keys).toEqual([
      {
        audiences: ['API'],
        comments: 'Athena',
        created_at: expect.any(String),
        expiry_date: expect.any(String),
        key_id: 'standin-key-1'
      }
    ])
    expect(JSON.stringify(keys)).not.toContain(KEY)
    expect((await call(workbench, 'GET', '/api/v2/users/someone-else/v2_keys')).status).toBe(403)
  })

  it('has no call for a run’s log, and answers 404 to a path it does not know and 405 to a method', async () => {
    const workbench = await standin()
    const project = workbench.projectNamed('Pipelines').id
    const job = workbench.addJob(project, { name: 'J', script: 'scripts/hello.py' })
    const run = workbench.startRun(job.id)

    expect(
      (await call(workbench, 'GET', `/api/v2/projects/${project}/jobs/${job.id}/runs/${run.id}/logs`)).status
    ).toBe(404)
    expect((await call(workbench, 'DELETE', `/api/v2/projects/${project}`)).status).toBe(405)
    expect((await call(workbench, 'GET', '/api/v1/projects')).status).toBe(404)
  })

  it('keeps project paths inside the project', () => {
    expect(projectPath('')).toBe('')
    expect(projectPath('.')).toBe('')
    expect(projectPath('/a//b/./c/')).toBe('a/b/c')
    expect(projectPath('a/../b')).toBe('b')
    expect(() => projectPath('../x')).toThrow('invalid path')
    expect(() => projectPath('a/../../x')).toThrow('invalid path')
  })

  it('serves a certificate given to it, and makes one for 127.0.0.1 signed by an authority it does not keep', async () => {
    const tls = newCertificates({ days: 2 })

    expect(Object.keys(tls).sort()).toEqual(['ca', 'cert', 'key'])

    const workbench = await standin({ tls })

    expect(workbench.ca).toBe(tls.ca)
    expect((await call(workbench, 'GET', '/api/v2/projects')).status).toBe(200)
    await expect(call(workbench, 'GET', '/api/v2/projects', { ca: newCertificates().ca })).rejects.toThrow()
  })
})

// ── Never in the app ──

const DESKTOP = path.resolve(import.meta.dirname, '../..')

function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(folder, entry.name)

    if (entry.isDirectory()) {
      return entry.name === 'node_modules' || full === path.join(DESKTOP, 'electron/athena/dev') ? [] : sources(full)
    }

    return /\.(c|m)?tsx?$/.test(entry.name) && !/\.test(-helper)?\.(c|m)?tsx?$/.test(entry.name) ? [full] : []
  })
}

describe('the stand-in is never part of the app', () => {
  it('is imported by no app file under electron/ or src/, only by tests and the developer’s stand-in', () => {
    const importers = [...sources(path.join(DESKTOP, 'electron')), ...sources(path.join(DESKTOP, 'src'))].filter(file =>
      /from\s+['"][^'"]*expedition-standin(\.ts)?['"]|import\(\s*['"][^'"]*expedition-standin/.test(
        readFileSync(file, 'utf8')
      )
    )

    expect(importers).toEqual([])
  })

  it('is left out of the packaged files, which take Electron main only as its bundle in dist/', () => {
    const config = readFileSync(path.join(DESKTOP, 'electron-builder.config.cjs'), 'utf8')

    expect(config).toMatch(/files: \['dist\/\*\*', 'assets\/\*\*', 'public\/\*\*', 'package\.json'\]/)
  })
})

// ── The developer's stand-in ──

const SCRIPT = path.join(import.meta.dirname, 'dev', 'expedition-standin.ts')

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer()

    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo

      probe.close(() => resolve(port))
    })
  })

const children: ChildProcess[] = []
const folders: string[] = []

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => {
        child.once('exit', () => resolve())
        child.kill('SIGTERM')
      })
    }
  }

  for (const folder of folders.splice(0)) {
    rmSync(folder, { force: true, recursive: true })
  }
})

/** Start the script and wait until it says it listens, or until it exits. */
async function devStandin(args: string[]): Promise<{ child: ChildProcess; output: () => string }> {
  const child = spawn(process.execPath, [SCRIPT, ...args], {
    env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin', TMPDIR: process.env.TMPDIR },
    stdio: ['ignore', 'pipe', 'pipe']
  })

  let text = ''

  children.push(child)
  child.stdout.on('data', chunk => (text += String(chunk)))
  child.stderr.on('data', chunk => (text += String(chunk)))

  await new Promise<void>(resolve => {
    const timer = setInterval(() => {
      if (text.includes('Ctrl-C stops it') || child.exitCode !== null) {
        clearInterval(timer)
        resolve()
      }
    }, 20)
  })

  return { child, output: () => text }
}

const printed = (text: string, label: string): string =>
  new RegExp(`^\\s*${label}\\s+(\\S+)`, 'm').exec(text)?.[1] ?? ''

describe.skipIf(process.platform === 'win32')('the stand-in workbench a developer runs', () => {
  it('prints its address and key, writes the dev overrides and its authority, and answers the key', async () => {
    const dir = mkdtempSync('/tmp/aesi-')
    const port = await freePort()

    folders.push(dir)

    const started = await devStandin(['--dir', dir, '--port', String(port)])
    const text = started.output()
    const real = realpathSync(dir)
    const key = printed(text, 'Key')
    const url = `https://127.0.0.1:${port}`

    expect(printed(text, 'Address')).toBe(url)
    expect(key).toMatch(/^standin-expedition-key-[A-Za-z0-9_-]{12}$/)
    expect(text).toContain(`ATHENA_DEV_OVERRIDES_FILE=${path.join(real, 'dev-overrides.json')}`)
    // Slice 38: and the variable that has a Desktop with dev overrides trust its authority (expedition-dev.ts).
    expect(text).toContain(`ATHENA_EXPEDITION_CA_FILE=${path.join(real, 'ca.pem')}`)
    expect(JSON.parse(readFileSync(path.join(real, 'dev-overrides.json'), 'utf8'))).toEqual({
      expedition: { base_url: url }
    })
    expect(statSync(path.join(real, 'key')).mode & 0o077).toBe(0)
    expect(statSync(path.join(real, 'server-key.pem')).mode & 0o077).toBe(0)

    const ca = readFileSync(path.join(real, 'ca.pem'), 'utf8')

    const reply = await new Promise<number>((resolve, reject) => {
      const req = request(`${url}/api/v2/projects`, { ca, headers: { authorization: `Bearer ${key}` } }, res => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })

      req.on('error', reject)
      req.end()
    })

    expect(reply).toBe(200)

    // Stopped and started again: the same key and authority, so what the developer set up still holds.
    started.child.kill('SIGINT')
    await new Promise<void>(resolve => started.child.once('exit', () => resolve()))
    expect(started.output()).toContain('Stand-in workbench stopped.')

    const again = await devStandin(['--dir', dir, '--port', String(port)])

    expect(printed(again.output(), 'Key')).toBe(key)
    expect(again.output()).toContain('kept from an earlier run')
    expect(readFileSync(path.join(real, 'ca.pem'), 'utf8')).toBe(ca)
  }, 30_000)

  it('ends its runs by itself when it is told after how long', async () => {
    const dir = mkdtempSync('/tmp/aesi-')

    folders.push(dir)

    const started = await devStandin(['--dir', dir, '--port', String(await freePort()), '--runs-end', '1'])
    const text = started.output()
    const key = printed(text, 'Key')
    const workbench = { ca: readFileSync(path.join(dir, 'ca.pem'), 'utf8'), url: printed(text, 'Address') } as ExpeditionStandin

    const ask = (method: string, at: string, body?: unknown) =>
      call(workbench, method, `/api/v2/projects${at}`, { key, ...(body ? { body: JSON.stringify(body) } : {}) })

    const project = (await ask('GET', '')).json().projects.find((each: { name: string }) => each.name === 'Pipelines').id
    const job = (await ask('POST', `/${project}/jobs`, { name: 'Count', script: 'scripts/hello.py' })).json().id
    const runs = `/${project}/jobs/${job}/runs`
    const well = (await ask('POST', runs, { arguments: '--day 2026-12-11' })).json().id
    const badly = (await ask('POST', runs, { arguments: '--day fail' })).json().id
    const statusOf = async (id: string) => (await ask('GET', `${runs}/${id}`)).json().status

    await expect.poll(() => statusOf(well), { timeout: 10_000 }).toBe('ENGINE_SUCCEEDED')
    await expect.poll(() => statusOf(badly), { timeout: 10_000 }).toBe('ENGINE_FAILED')

    const refused = await devStandin(['--dir', dir, '--runs-end', 'soon'])

    expect(refused.child.exitCode).toBe(1)
    expect(refused.output()).toContain('--runs-end must be a number of seconds')
  }, 30_000)

  it('makes nothing outside a temporary directory', async () => {
    const outside = `/athena-expedition-standin-${process.pid}/workbench`
    const refused = await devStandin(['--dir', outside])

    expect(refused.child.exitCode).toBe(1)
    expect(refused.output()).toContain('must be a folder inside a temporary directory')
    expect(existsSync(path.dirname(outside))).toBe(false)
  }, 30_000)
})
