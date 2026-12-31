// Athena's Project section (F39 slice 13): the names of files that likely hold a password or a key, which main copies
// nowhere. It is hermes's rule (`looks_secret`, hermes_cli/athena_folder_listing.py), which names such a file in the
// project's list; tests/hermes_cli/test_athena_folder_secret_names.py compares the two on the same names.

const ENV = ['.env', '.env.local', '.env.development', '.env.production', '.env.test', '.env.staging', '.envrc']
const SHOWN_ENV = ['dist', 'example', 'sample', 'template']

const NAME =
  /^(?:\.envrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..+)?|\.(?:npmrc|netrc|pypirc|pgpass)|_netrc|.+\.(?:env|pem|pfx|p12|kdbx|ppk))$/s

const FOLDER = /(?:^|\/)(?:\.ssh|\.gnupg)\/|(?:^|\/)\.aws\/credentials$/

/** Whether a file with this path or name likely holds a password or a key. */
export function looksSecret(file: string): boolean {
  const path = file.replace(/\\/g, '/').normalize('NFKC').toLowerCase()
  const name = path.slice(path.lastIndexOf('/') + 1)

  if (ENV.includes(name) || FOLDER.test(path)) {
    return true
  }

  if (name.startsWith('.env.')) {
    return !SHOWN_ENV.includes(name.slice('.env.'.length))
  }

  return NAME.test(name) && !name.endsWith('.pub')
}
