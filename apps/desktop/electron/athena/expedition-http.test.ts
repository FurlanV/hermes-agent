// F28 slice 45: the Desktop sends the workbench only the calls on a closed list (expedition-http.ts, design D).
//
// - The whole list is pinned here: a call is added to `EXPEDITION_CALLS` only with this test, by the slice that makes
//   it.
// - The list never holds a call that makes or deletes a key, a delete outside a project's `.athena/trash/`, or a path
//   of collaborators, teams, quotas, site settings, runtimes (but reading them), credentials, applications, models or
//   experiments.
// - A request off the list, a value that does not pass its pattern and a query the call does not take are refused
//   before a request is built: the stand-in workbench (expedition-standin.ts) sees nothing.
import { afterEach, describe, expect, test } from 'vitest'

import {
  EXPEDITION_CALLS,
  EXPEDITION_PARAMETERS,
  EXPEDITION_TRASH_PREFIX,
  type ExpeditionCall,
  ExpeditionCallRefused,
  expeditionDownload,
  expeditionPath,
  expeditionRequest,
  expeditionUrl
} from './expedition-http'
import { type ExpeditionStandin, startExpeditionStandin } from './expedition-standin'

const KEY = 'fake-expedition-key-for-tests-0000-not-real-45aa'
const BASE = 'https://research.apps.dap.sickkids.ca'

let standins: ExpeditionStandin[] = []

afterEach(async () => {
  await Promise.all(standins.map(standin => standin.close()))
  standins = []
})

async function standin(): Promise<ExpeditionStandin> {
  const started = await startExpeditionStandin({ key: KEY })
  standins.push(started)

  return started
}

const refusal = (run: () => unknown): string | null => {
  try {
    run()
  } catch (error) {
    return error instanceof ExpeditionCallRefused ? error.reason : `other: ${String(error)}`
  }

  return null
}

/** The list, widened to what any call may be, so the rules below read every call as it could be. */
const calls = (): { method: string; name: string; path: string }[] =>
  Object.entries(EXPEDITION_CALLS).map(([name, spec]) => ({ method: spec.method, name, path: spec.path }))

describe('the closed list', () => {
  test('is exactly these calls: a new one changes this test', () => {
    expect(EXPEDITION_CALLS).toEqual({
      createJob: {
        fields: [
          'name',
          'script',
          'cpu',
          'memory',
          'nvidia_gpu',
          'runtime_identifier',
          'arguments',
          'timeout',
          'schedule',
          'timezone',
          'parent_id'
        ],
        method: 'POST',
        path: '/api/v2/projects/{project_id}/jobs'
      },
      createJobRun: { fields: [], method: 'POST', path: '/api/v2/projects/{project_id}/jobs/{job_id}/runs' },
      deleteTrashItem: { answer: 'empty', method: 'DELETE', path: '/api/v2/projects/{project_id}/files/{trash_path}' },
      downloadFile: { answer: 'bytes', method: 'POST', path: '/api/v2/projects/{project_id}/files/{path}:download' },
      listFiles: { method: 'GET', path: '/api/v2/projects/{project_id}/files/{path}' },
      listRootFiles: { method: 'GET', path: '/api/v2/projects/{project_id}/files/' },
      listKeys: { method: 'GET', path: '/api/v2/users/{username}/v2_keys' },
      getJob: { method: 'GET', path: '/api/v2/projects/{project_id}/jobs/{job_id}' },
      getJobRun: { method: 'GET', path: '/api/v2/projects/{project_id}/jobs/{job_id}/runs/{run_id}' },
      getProject: { method: 'GET', path: '/api/v2/projects/{project_id}' },
      listAllJobs: { method: 'GET', path: '/api/v2/jobs', query: ['page_size', 'page_token', 'search_filter'] },
      listCpuProfiles: { method: 'GET', path: '/api/v2/cpuprofiles', query: ['page_size', 'page_token'] },
      listGpuProfiles: { method: 'GET', path: '/api/v2/nodelabels', query: ['page_size', 'page_token'] },
      listJobRuns: {
        method: 'GET',
        path: '/api/v2/projects/{project_id}/jobs/{job_id}/runs',
        query: ['page_size', 'page_token', 'search_filter', 'sort']
      },
      listJobs: {
        method: 'GET',
        path: '/api/v2/projects/{project_id}/jobs',
        query: ['page_size', 'page_token', 'search_filter', 'sort']
      },
      listProjects: { method: 'GET', path: '/api/v2/projects', query: ['page_size', 'page_token', 'search_filter'] },
      listRuntimes: { method: 'GET', path: '/api/v2/runtimes', query: ['page_size', 'page_token'] },
      listUsersQuota: { method: 'GET', path: '/api/v2/usersquota', query: ['page_size', 'page_token'] },
      listWorkloadExecutions: {
        method: 'GET',
        path: '/api/v2/workloads/executions',
        query: ['page_size', 'page_token', 'search_filter', 'sort']
      },
      renameFile: { body: { path: 'path' }, method: 'PATCH', path: '/api/v2/projects/{project_id}/files/{path}' },
      stopJobRun: {
        fields: [],
        method: 'POST',
        path: '/api/v2/projects/{project_id}/jobs/{job_id}/runs/{run_id}:stop'
      },
      updateJob: {
        fields: [
          'name',
          'script',
          'cpu',
          'memory',
          'nvidia_gpu',
          'runtime_identifier',
          'arguments',
          'timeout',
          'schedule',
          'timezone',
          'parent_id'
        ],
        method: 'PATCH',
        path: '/api/v2/projects/{project_id}/jobs/{job_id}'
      },
      uploadFile: { answer: 'empty', method: 'POST', path: '/api/v2/projects/{project_id}/files', upload: 'path' },
      validateKey: { method: 'POST', path: '/api/v2/auth/validate_key' }
    })
    expect(Object.isFrozen(EXPEDITION_CALLS)).toBe(true)

    for (const spec of Object.values(EXPEDITION_CALLS)) {
      expect(Object.isFrozen(spec)).toBe(true)
    }
  })

  test('the values a path may hold are these, each with its pattern', () => {
    expect(Object.keys(EXPEDITION_PARAMETERS).sort()).toEqual([
      'job_id',
      'path',
      'project_id',
      'run_id',
      'trash_path',
      'username'
    ])
    expect(EXPEDITION_TRASH_PREFIX).toBe('.athena/trash/')
  })

  test('every call is under /api/v2/, names only known values, and has no query or fragment in its path', () => {
    for (const { name, path } of calls()) {
      expect(path, name).toMatch(/^\/api\/v2\/[a-z0-9_/{}:.-]+$/)
      expect(path, name).not.toMatch(/\/\.\.?(\/|$)|\/\/|[?#]/)

      for (const [, param] of path.matchAll(/\{([^{}]*)\}/g)) {
        expect(Object.keys(EXPEDITION_PARAMETERS), `${name}: {${param}}`).toContain(param)
      }
    }
  })

  test('holds no call that makes, rotates or deletes a key', () => {
    for (const { method, name, path } of calls()) {
      expect(/\/v1_key/.test(path), name).toBe(false)

      if (/\/v2_keys/.test(path)) {
        expect(method, name).toBe('GET')
      }
    }
  })

  test('holds no delete but one of an item in a project`s trash: no project, no job, nothing outside the trash', () => {
    for (const { method, name, path } of calls()) {
      if (method === 'DELETE') {
        expect(path, name).toMatch(/^\/api\/v2\/projects\/\{project_id\}\/files\/\{trash_path\}$/)
      }

      // `trash_path` is only for that delete.
      if (path.includes('{trash_path}')) {
        expect(method, name).toBe('DELETE')
      }
    }
  })

  test('holds no path of collaborators, teams, quotas, site settings, runtimes (but reading them), credentials, applications, models or experiments', () => {
    const never =
      /collaborators|teams|groups|quota|\/site\/|credential|dockercredentials|applications|models|experiments|registry|runtimerepos|runtimeaddons|copilot|amps|diagnostics|machineusers|resourcegroup|default-quota|sync\//

    for (const { method, name, path } of calls()) {
      // The one quota Athena reads is the user's own (`GET /api/v2/usersquota`), for the job dialog.
      if (!(method === 'GET' && path === '/api/v2/usersquota')) {
        expect(never.test(path), `${name} ${method} ${path}`).toBe(false)
      }

      if (/\/(runtimes|cpuprofiles|nodelabels)\b/.test(path)) {
        expect(method, name).toBe('GET')
      }
    }
  })

  test('no call`s body can carry who a job runs as, who is mailed, what is attached, or environment variables', () => {
    const never = ['run_as', 'recipients', 'attachments', 'environment', 'kernel', 'parent_job_id']

    for (const [name, spec] of Object.entries(EXPEDITION_CALLS) as [string, { body?: object; fields?: string[] }][]) {
      for (const field of [...(spec.fields ?? []), ...Object.keys(spec.body ?? {})]) {
        expect(
          never.some(word => field.includes(word)) || /recipients|^success_|^failure_/.test(field),
          `${name}.${field}`
        ).toBe(false)
      }
    }
  })

  test('writes only to a project`s files, jobs and runs, besides the key`s own validation', () => {
    for (const { method, name, path } of calls()) {
      if (method !== 'GET' && path !== '/api/v2/auth/validate_key') {
        expect(path, name).toMatch(/^\/api\/v2\/projects\/\{project_id\}\/(files|jobs)(\/|$)/)
      }
    }
  })
})

describe('a request off the list is refused inside the Desktop and nothing is sent', () => {
  test('a call that is not on the list', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }

    for (const call of [
      'deleteProject',
      'createKey',
      'deleteKey',
      'addCollaborator',
      '__proto__',
      'toString',
      'constructor',
      'hasOwnProperty',
      ''
    ]) {
      expect(
        refusal(() => expeditionRequest(target, call as ExpeditionCall, KEY)),
        call
      ).toBe('unknown_call')
      expect(
        refusal(() => expeditionUrl(BASE, call as ExpeditionCall)),
        call
      ).toBe('unknown_call')
    }

    // Give the stand-in time to see a request, were one sent.
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(workbench.requests).toEqual([])
  })

  test('a value the call`s path does not name, or a query it does not take', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }

    expect(
      refusal(() => expeditionRequest(target, 'validateKey', KEY, { params: { project_id: 'abcd-efgh' } as never }))
    ).toBe('bad_parameter')
    expect(refusal(() => expeditionRequest(target, 'validateKey', KEY, { query: { page_size: 1 } }))).toBe('bad_query')
    expect(refusal(() => expeditionUrl(BASE, 'validateKey', {}, { search: 'x' }))).toBe('bad_query')

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(workbench.requests).toEqual([])
  })

  test('a user name that does not pass its pattern: the key list is not asked for', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }

    for (const username of ['', '..', '../projects', 'researcher1/..', 'a?b', 'a#b', 'a:b', 'a/b']) {
      expect(
        refusal(() => expeditionRequest(target, 'listKeys', KEY, { params: { username } })),
        username
      ).toBe('bad_parameter')
    }

    expect(refusal(() => expeditionRequest(target, 'listKeys', KEY, { params: {} as never }))).toBe('bad_parameter')

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(workbench.requests).toEqual([])

    // A good one is put in the path, and only that call goes.
    expect(await expeditionRequest(target, 'listKeys', KEY, { params: { username: 'researcher1' } })).toMatchObject({
      status: 200
    })
    expect(workbench.requests.map(request => `${request.method} ${request.path}`)).toEqual([
      'GET /api/v2/users/researcher1/v2_keys'
    ])
  })

  test('the message names no value', () => {
    try {
      expeditionPath('/api/v2/projects/{project_id}', { project_id: '../secret-value' })
    } catch (error) {
      expect(String(error)).not.toContain('secret-value')
      expect((error as ExpeditionCallRefused).reason).toBe('bad_parameter')
    }
  })

  test('a call on the list still goes: validate_key reaches the stand-in once', async () => {
    const workbench = await standin()

    expect(
      await expeditionRequest({ baseUrl: workbench.url, ca: workbench.ca }, 'validateKey', KEY, {
        body: { audience: 'API' }
      })
    ).toMatchObject({ status: 200 })
    expect(workbench.requests.map(request => `${request.method} ${request.path}`)).toEqual([
      'POST /api/v2/auth/validate_key'
    ])
  })
})

describe('a value is checked against its pattern before it is put into a path', () => {
  const PROJECT = '/api/v2/projects/{project_id}'
  const FILE = '/api/v2/projects/{project_id}/files/{path}'
  const DOWNLOAD = '/api/v2/projects/{project_id}/files/{path}:download'
  const TRASH = '/api/v2/projects/{project_id}/files/{trash_path}'
  const RUN = '/api/v2/projects/{project_id}/jobs/{job_id}/runs/{run_id}:stop'
  const KEYS = '/api/v2/users/{username}/v2_keys'

  test('good values are put in, each segment percent-encoded', () => {
    expect(expeditionPath(PROJECT, { project_id: 'abcd-efgh-ijkl-mnop' })).toBe('/api/v2/projects/abcd-efgh-ijkl-mnop')
    expect(expeditionPath(FILE, { path: 'scripts/my file (v2).py', project_id: 'p1' })).toBe(
      '/api/v2/projects/p1/files/scripts/my%20file%20(v2).py'
    )
    expect(expeditionPath(DOWNLOAD, { path: 'results/summary.csv', project_id: 'p1' })).toBe(
      '/api/v2/projects/p1/files/results/summary.csv:download'
    )
    expect(expeditionPath(TRASH, { project_id: 'p1', trash_path: '.athena/trash/2026-12-13/old.py' })).toBe(
      '/api/v2/projects/p1/files/.athena/trash/2026-12-13/old.py'
    )
    expect(expeditionPath(RUN, { job_id: 'j1ab', project_id: 'p1', run_id: 'r9zz0000aaaa1111' })).toBe(
      '/api/v2/projects/p1/jobs/j1ab/runs/r9zz0000aaaa1111:stop'
    )
    expect(expeditionPath(KEYS, { username: 'first.last@sickkids' })).toBe(
      '/api/v2/users/first.last%40sickkids/v2_keys'
    )
    expect(expeditionPath('/api/v2/jobs')).toBe('/api/v2/jobs')
  })

  test('an id with /.., ?, #, :, a separator, a space or nothing is refused', () => {
    for (const id of [
      '',
      '..',
      '.',
      '../jobs',
      'p1/..',
      'p1/../../users',
      'p1?x=1',
      'p1#frag',
      'p1:stop',
      ':download',
      'p1/jobs',
      'p1\\jobs',
      'p 1',
      '%2e%2e',
      'p1%2F..',
      '-leading-dash',
      'x'.repeat(129),
      'p1\n',
      'é'
    ]) {
      for (const name of ['project_id', 'job_id', 'run_id']) {
        const params = { job_id: 'j1', project_id: 'p1', run_id: 'r1', [name]: id }

        expect(
          refusal(() => expeditionPath(RUN, params)),
          `${name} ${JSON.stringify(id)}`
        ).toBe('bad_parameter')
      }
    }
  })

  test('a file path with /.., ?, #, :, %, a leading or doubled slash is refused', () => {
    for (const path of [
      '',
      '/etc/passwd',
      '../other',
      'a/../../b',
      'a/..',
      './a',
      'a/./b',
      'a//b',
      'a/',
      'a?b',
      'a#b',
      'a:download',
      'a.py:download',
      'a%2F..%2Fb',
      'a\\..\\b',
      'a\u0000b',
      'a\nb',
      'x'.repeat(4097)
    ]) {
      expect(
        refusal(() => expeditionPath(FILE, { path, project_id: 'p1' })),
        JSON.stringify(path)
      ).toBe('bad_parameter')
    }
  })

  test('a delete reaches only an item in the trash', () => {
    for (const trash of [
      'scripts/hello.py',
      '.athena/trash/',
      '.athena/trash',
      '.athena/trashcan/x',
      '.athena/runs/x.log',
      '.athena/trash/../../scripts/hello.py',
      '.athena/trash/a/../../../b',
      'x/.athena/trash/a'
    ]) {
      expect(
        refusal(() => expeditionPath(TRASH, { project_id: 'p1', trash_path: trash })),
        trash
      ).toBe('bad_parameter')
    }
  })

  test('a user name with a separator, ?, #, :, or nothing is refused', () => {
    for (const username of ['', '..', 'a/b', '../projects', 'a?b', 'a#b', 'a:b', 'a b', '.hidden']) {
      expect(
        refusal(() => expeditionPath(KEYS, { username })),
        username
      ).toBe('bad_parameter')
    }
  })

  test('a missing value, one that is not text, one the path does not name, and an unknown name are refused', () => {
    expect(refusal(() => expeditionPath(FILE, { project_id: 'p1' }))).toBe('bad_parameter')
    expect(refusal(() => expeditionPath(PROJECT, { project_id: 7 }))).toBe('bad_parameter')
    expect(refusal(() => expeditionPath(PROJECT, { job_id: 'j1', project_id: 'p1' }))).toBe('bad_parameter')
    expect(refusal(() => expeditionPath('/api/v2/{anything}', { anything: 'x' }))).toBe('bad_parameter')
    expect(refusal(() => expeditionPath('/api/v2/{__proto__}', {}))).toBe('bad_parameter')
  })
})

describe('a download (slice 23): a file`s content, cut at the cap while it arrives', () => {
  test('a file under the cap comes whole, with the size the workbench announced', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }
    const [pipelines] = workbench.projectList()

    const answer = await expeditionDownload(target, 'downloadFile', KEY, {
      params: { path: 'scripts/hello.py', project_id: pipelines!.id }
    })

    expect(answer).toEqual({
      bytes: Buffer.from('print("hello from the stand-in")\n'),
      size: 33,
      status: 200,
      truncated: false
    })
    expect(workbench.requests.map(request => `${request.method} ${request.path}`)).toEqual([
      `POST /api/v2/projects/${pipelines!.id}/files/scripts/hello.py:download`
    ])
  })

  test('a file over the cap is cut at the cap and says so; it is never refused as too large', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }
    const [pipelines] = workbench.projectList()

    workbench.writeFile(pipelines!.id, 'big.txt', 'x'.repeat(200_000))

    const answer = await expeditionDownload(target, 'downloadFile', KEY, {
      limits: { maxBytes: 1000 },
      params: { path: 'big.txt', project_id: pipelines!.id }
    })

    expect(answer).toMatchObject({ size: 200_000, status: 200, truncated: true })
    expect((answer as { bytes: Buffer }).bytes).toEqual(Buffer.from('x'.repeat(1000)))
  })

  test('an answer that is not 2xx gives its status; a download goes only through expeditionDownload', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }
    const [pipelines] = workbench.projectList()

    expect(
      await expeditionDownload(target, 'downloadFile', KEY, {
        params: { path: 'missing.txt', project_id: pipelines!.id }
      })
    ).toMatchObject({ status: 404 })
    expect(() => expeditionRequest(target, 'downloadFile', KEY, { params: { path: 'a', project_id: 'p1' } })).toThrow(
      /expeditionDownload/
    )
    expect(() => expeditionDownload(target, 'listFiles', KEY, { params: { path: 'a', project_id: 'p1' } })).toThrow(
      /only a download/
    )
  })

  test('the project`s own folder has its own call, as no path value can be empty', async () => {
    expect(expeditionUrl(BASE, 'listRootFiles', { project_id: 'p1' }).pathname).toBe('/api/v2/projects/p1/files/')
    expect(refusal(() => expeditionUrl(BASE, 'listFiles', { path: '', project_id: 'p1' }))).toBe('bad_parameter')

    const workbench = await standin()
    const [pipelines] = workbench.projectList()

    expect(
      await expeditionRequest({ baseUrl: workbench.url, ca: workbench.ca }, 'listRootFiles', KEY, {
        params: { project_id: pipelines!.id }
      })
    ).toMatchObject({
      body: { files: [expect.objectContaining({ path: 'README.md' }), expect.anything()] },
      status: 200
    })
  })
})

describe('an upload (slice 24): one file as multipart, the part named by its place in the project', () => {
  test('the file reaches the project at its place, and an empty answer is an answer', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }
    const [pipelines] = workbench.projectList()
    const content = Buffer.from('a,b\r\n--athena-not-the-boundary\r\n1,2\n')

    expect(
      await expeditionRequest(target, 'uploadFile', KEY, {
        file: { content, path: 'data/in.csv' },
        params: { project_id: pipelines!.id }
      })
    ).toEqual({ body: {}, status: 200 })
    expect(workbench.readFile(pipelines!.id, 'data/in.csv')).toEqual(content)
    expect(workbench.requests.at(-1)).toMatchObject({
      headers: expect.objectContaining({ 'content-type': expect.stringMatching(/^multipart\/form-data; boundary=/) }),
      method: 'POST',
      parts: [{ name: 'data/in.csv', size: content.length }],
      path: `/api/v2/projects/${pipelines!.id}/files`
    })
  })

  test('an upload without its file, with a place that is not a path, or with a JSON body is refused; nothing is sent', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }
    const params = { project_id: 'p1' }
    const content = Buffer.from('x')

    for (const path of ['', '/etc/passwd', '../x', 'a/../b', 'a?b', 'a:b', 'a"b', 'a\nb']) {
      expect(
        refusal(() => expeditionRequest(target, 'uploadFile', KEY, { file: { content, path }, params })),
        JSON.stringify(path)
      ).toBe('bad_body')
    }

    expect(refusal(() => expeditionRequest(target, 'uploadFile', KEY, { params }))).toBe('bad_body')
    expect(
      refusal(() =>
        expeditionRequest(target, 'uploadFile', KEY, { body: { a: 1 }, file: { content, path: 'a' }, params })
      )
    ).toBe('bad_body')
    expect(
      refusal(() =>
        expeditionRequest(target, 'uploadFile', KEY, { file: { content: 'x' as unknown as Buffer, path: 'a' }, params })
      )
    ).toBe('bad_body')
    // A file given to a call that is not an upload.
    expect(refusal(() => expeditionRequest(target, 'validateKey', KEY, { file: { content, path: 'a' } }))).toBe(
      'bad_body'
    )

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(workbench.requests).toEqual([])
  })
})

describe('a rename (slice 25): a move inside a project, its new place checked like a path', () => {
  test('moves a file into another folder of the project, which the stand-in makes', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }
    const [pipelines] = workbench.projectList()

    expect(
      await expeditionRequest(target, 'renameFile', KEY, {
        body: { path: '.athena/trash/20261213T040000Z-abcdef/hello.py' },
        params: { path: 'scripts/hello.py', project_id: pipelines!.id }
      })
    ).toMatchObject({ body: { path: '.athena/trash/20261213T040000Z-abcdef/hello.py' }, status: 200 })
    expect(workbench.readFile(pipelines!.id, 'scripts/hello.py')).toBeUndefined()
    expect(workbench.readFile(pipelines!.id, '.athena/trash/20261213T040000Z-abcdef/hello.py')).toBeDefined()
    expect(workbench.requests.at(-1)).toMatchObject({
      body: JSON.stringify({ path: '.athena/trash/20261213T040000Z-abcdef/hello.py' }),
      method: 'PATCH'
    })
  })

  test('a new place that is not a path, a body with more or other fields, or none is refused; nothing is sent', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }
    const params = { path: 'scripts/hello.py', project_id: 'p1' }

    for (const body of [
      undefined,
      null,
      'x',
      [],
      {},
      { path: '' },
      { path: '/etc/passwd' },
      { path: '../other' },
      { path: 'a:b' },
      { path: 7 },
      { path: 'ok.py', is_dir: true },
      { name: 'ok.py' },
      { __proto__: { path: 'ok.py' } }
    ]) {
      expect(
        refusal(() => expeditionRequest(target, 'renameFile', KEY, { body, params })),
        JSON.stringify(body)
      ).toBe('bad_body')
    }

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(workbench.requests).toEqual([])
  })
})

describe('a job and its run (slice 30): a body of the listed plain fields only', () => {
  test('creates a job with the listed fields and starts its run with an empty body', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }
    const [pipelines] = workbench.projectList()

    const body = {
      arguments: '--month 2026-11',
      cpu: 2,
      memory: 8,
      name: 'Counts',
      nvidia_gpu: 0,
      runtime_identifier: 'docker.repository.example.invalid/cml/python:1',
      script: 'scripts/hello.py',
      timeout: 600
    }

    const created = await expeditionRequest(target, 'createJob', KEY, { body, params: { project_id: pipelines!.id } })

    expect(created).toMatchObject({ body: { name: 'Counts', script: 'scripts/hello.py' }, status: 200 })

    const jobId = (created as { body: { id: string } }).body.id

    const run = await expeditionRequest(target, 'createJobRun', KEY, {
      body: {},
      params: { job_id: jobId, project_id: pipelines!.id }
    })

    expect(run).toMatchObject({ body: { job_id: jobId, status: 'ENGINE_SCHEDULING' }, status: 200 })
    expect(workbench.requests.map(request => [request.method, request.body])).toEqual([
      ['POST', JSON.stringify(body)],
      ['POST', '{}']
    ])
  })

  test('who a job runs as, a recipient, an attachment, environment variables or any other field: refused, nothing sent', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }
    const good = { name: 'Counts', script: 'run.py' }

    for (const body of [
      undefined,
      null,
      [],
      'x',
      { ...good, run_as: 7 },
      { ...good, recipients: [{ email: 'boss@example.invalid' }] },
      { ...good, attachments: ['report.csv'] },
      { ...good, environment: { DB_PASSWORD: 'x' } },
      { ...good, success_recipients: 'boss@example.invalid' },
      { ...good, kernel: 'python3' },
      { ...good, retry_enabled: true },
      { ...good, parent_job_id: 'j1' },
      { ...good, name: { inside: 'an object' } },
      { ...good, arguments: ['a', 'list'] },
      { ...good, cpu: Number.NaN }
    ]) {
      expect(
        refusal(() => expeditionRequest(target, 'createJob', KEY, { body, params: { project_id: 'p1' } })),
        JSON.stringify(body)
      ).toBe('bad_body')
    }

    for (const body of [undefined, { environment: { A: 'b' } }, { arguments: '--again' }]) {
      expect(
        refusal(() =>
          expeditionRequest(target, 'createJobRun', KEY, { body, params: { job_id: 'j1', project_id: 'p1' } })
        ),
        JSON.stringify(body)
      ).toBe('bad_body')
    }

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(workbench.requests).toEqual([])
  })
})

describe('the trash delete (slice 26): the one DELETE, only for a path under `.athena/trash/`', () => {
  test('removes one delete`s folder of the trash for good', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }
    const [pipelines] = workbench.projectList()

    workbench.writeFile(pipelines!.id, '.athena/trash/20261213T040000Z-abcdef/hello.py', 'x')
    workbench.writeFile(pipelines!.id, '.athena/trash/20261213T040000Z-abcdef/.athena-origin', 'scripts/hello.py\n')

    expect(
      await expeditionRequest(target, 'deleteTrashItem', KEY, {
        params: { project_id: pipelines!.id, trash_path: '.athena/trash/20261213T040000Z-abcdef' }
      })
    ).toMatchObject({ status: 200 })
    expect(workbench.paths(pipelines!.id).filter(item => item.startsWith('.athena/trash/2'))).toEqual([])
    expect(workbench.requests.at(-1)).toMatchObject({
      method: 'DELETE',
      path: `/api/v2/projects/${pipelines!.id}/files/.athena/trash/20261213T040000Z-abcdef`
    })
  })

  test('any other path, the trash itself or a way out of it is refused before anything is sent', async () => {
    const workbench = await standin()
    const target = { baseUrl: workbench.url, ca: workbench.ca }

    for (const trash of [
      'scripts/hello.py',
      '.athena',
      '.athena/trash',
      '.athena/trash/',
      '.athena/runs/x.log',
      '.athena/trash/../../scripts',
      '.athena/trash/a/../../b',
      '/.athena/trash/a',
      'x/.athena/trash/a',
      '.athena/trash/a?b',
      '.athena/trash/a:b'
    ]) {
      expect(
        refusal(() =>
          expeditionRequest(target, 'deleteTrashItem', KEY, { params: { project_id: 'p1', trash_path: trash } })
        ),
        trash
      ).toBe('bad_parameter')
    }

    // A path value under the name every other file call takes is not the delete's.
    expect(
      refusal(() =>
        expeditionRequest(target, 'deleteTrashItem', KEY, {
          params: { path: '.athena/trash/a', project_id: 'p1' } as never
        })
      )
    ).toBe('bad_parameter')

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(workbench.requests).toEqual([])
  })
})
