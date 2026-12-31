// Which names look like a file with a password or a key: the JSON of the athena repo
// (client/athena_projects/src/athena_projects/secret-names.json), as TypeScript so that the main bundle takes it without
// a JSON loader. scripts/athena-copies.mjs compares the two. project-secret-names.ts reads it.

export const SECRET_NAMES = {
  "about": "Which names look like a file with a password or a key. secret_names.py reads it, and the Desktop has a copy (electron/athena/secret-names-data.ts), read by project-secret-names.ts. The patterns are for a name as it reads: without accents, invisible characters and capitals, with the words of apiKey apart. They mean the same in Python and in JavaScript. Both test themselves on the examples.",
  "folders": [".git", ".ssh", ".aws", ".gnupg", ".azure", ".kube", ".docker"],
  "folder_words": "(?<![a-z])(?:secrets?|passwords?|credentials?)(?![a-z])",
  "endings": ["asc", "env", "gpg", "jks", "kdbx", "key", "keystore", "keytab", "ovpn", "p12", "p8", "pem", "pfx", "pgp", "ppk", "secret", "secrets", "token"],
  "names": [".envrc", ".git-credentials", ".htpasswd", ".netrc", "_netrc", ".npmrc", ".pgpass", "pgpass.conf", ".pypirc", ".renviron", "renviron.site", ".authinfo", "authinfo", "auth.json", "kubeconfig", "rclone.conf", ".my.cnf", "my.cnf", ".odbc.ini", "odbc.ini", ".dockercfg", "env.txt"],
  "shown_env": ["dist", "example", "sample", "template"],
  "words": "passwor[dt]|passwd|passphrase|passcode|credentials?(?![a-z])|api[ _-]?key|access[ _-]?token|mots?[ _-]?de[ _-]?passe|service[ _-]account|(?<![a-z])(?:pwd|mdp|client[ _-]secret)(?![a-z])|secrets?(?![a-z])",
  "last_words": "(?<![a-z])(?:keys?|tokens?)(?:[ _.-]*(?:old|new|bak|backup|copy|prod|dev|test|v?[0-9]+))*$",
  "key_pairs": "id_(?:rsa|dsa|ecdsa|ed25519)(?:[._-].*)?|id_[^.]+",
  "examples": {
    "secret": ["password.txt", "PASSWORDS.TXT", "\uff50assword.txt", "pass\u200bword.txt", "pass\u00adword.txt", "p\u00e4ssword.txt", "mot de passe.txt", "mdp.txt", "pwd.txt", "tokens.txt", "tokens.csv", "redcap_token.txt", "token", "api key.txt", "keys.txt", "aws_key.csv", "AwsKey.txt", "kubeconfig", "prod.env.bak", "env.txt", "credentials", "secret.txt", "my-secret.md", "mysecret.R", "secret", "id_rsa.txt", "authinfo", "rclone.conf", "my.cnf", "odbc.ini", ".Renviron", "Renviron.site", "passphrase.txt", "private_key.txt", "server.key.txt", "x.p8", "x.gpg", "x.asc", "sas_token.txt", "auth.json", "x.keytab", "secrets/a.md", "db-credentials.csv", "service-account.json", ".env", ".ENV", "app/.env.local", "x\\.env.prod", "prod.env", ".envrc", "id_rsa", "keys/id_ed25519.old", "server.pem", "a.kdbx", ".netrc", ".ssh/config", "a/.env.local", ".ENV.staging", ".env.\u017ftaging", ".env.other", "x/.envrc", "_netrc", ".pgpass", "keys/Lab.PFX", "db.kdbx", "x/.gnupg/a", ".aws/credentials", "x\\.ssh\\known", "a.pem.txt", "pa\u00dfword.txt", "p\u0430ssword.key", "Access Token.txt", "my secrets/list.csv", "clientSecret.txt", "\u202epassword.txt", "password\ufe0f.txt", "pass\udb40\udd01word.txt"],
    "ordinary": [".env.example", "id_rsa.pub", "environment.yml", "env", "id_table.csv", "id_map.csv", "notes.md", "secretion.csv", "scripts/identify.py", "key_results.md", "token_counts.csv", "monkey.csv", "tokenizer.py", "config.yaml", "data/weights.csv", "backlog/P3-weights.md", "age.csv", ".env.sample", "pem", "notes.txt", "ssh/config", ".pem", "id_card.png", "results/figure1.jpg", "keyboard.csv", "secretary.docx"]
  }
}
