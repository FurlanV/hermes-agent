// F19 slices 21, 22 and 25: the commands main refuses on the cluster, as a table of command lines. The rules read text: the
// cases say what they recognise, what they let run, and (at the end) what they are known to miss.
import { describe, expect, test } from 'vitest'

import {
  checkHpcCommand,
  HPC_DENIED_PROGRAMS,
  HPC_OWN_USER_PROGRAMS,
  HPC_SHELL_CONFIG_FILES,
  HPC_SUBMIT_PROGRAMS,
  hpcCommandCheck,
  type HpcRefusalCode,
  hpcRefusalMessage
} from './hpc-deny-list'

const USER = 'vfurlan'

const check = (command: string, denied: readonly string[] = []) => checkHpcCommand(command, { denied, username: USER })

type Refused = [command: string, code: HpcRefusalCode, program: null | string, subject?: string]

const REFUSED: Refused[] = [
  // a job asks the cluster for resources: it goes through hpc_submit and its dialog (slice 27)
  ['sbatch job.sh', 'use_hpc_submit', 'sbatch'],
  ['sbatch --array=0-99 --wrap="python run.py"', 'use_hpc_submit', 'sbatch'],
  ['cd results && sbatch ../job.sh', 'use_hpc_submit', 'sbatch'],
  ['JOB=$(sbatch --parsable job.sh)', 'use_hpc_submit', 'sbatch'],
  ['/opt/slurm/bin/sbatch job.sh', 'use_hpc_submit', 'sbatch'],
  ['env SBATCH_PARTITION=gpu sbatch job.sh', 'use_hpc_submit', 'sbatch'],
  ['srun -n 4 hostname', 'use_hpc_submit', 'srun'],
  ['srun sudo ls', 'use_hpc_submit', 'srun'],
  ['salloc -c 8 --time=1:00:00', 'use_hpc_submit', 'salloc'],
  ['for f in *.sh; do sbatch $f; done', 'use_hpc_submit', 'sbatch'],
  // a workflow manager's run submits jobs of its own (slice 28)
  ['snakemake --profile slurm -j 50', 'use_hpc_submit', 'snakemake'],
  ['snakemake', 'use_hpc_submit', 'snakemake'],
  ['cd pipeline && snakemake --cores 4 all', 'use_hpc_submit', 'snakemake'],
  ['nohup snakemake --executor slurm &', 'use_hpc_submit', 'snakemake'],
  ['nextflow run main.nf -profile slurm', 'use_hpc_submit', 'nextflow'],
  ['nextflow -log x.log run nf-core/rnaseq -r 3.14', 'use_hpc_submit', 'nextflow'],
  // sudo and su, wherever a shell would start them
  ['sudo ls', 'denied_program', 'sudo'],
  ['su', 'denied_program', 'su'],
  ['su - root', 'denied_program', 'su'],
  ['  sudo -u bob scancel 5', 'denied_program', 'sudo'],
  ['ls; sudo ls', 'denied_program', 'sudo'],
  ['ls;sudo ls', 'denied_program', 'sudo'],
  ['cd /tmp && sudo make install', 'denied_program', 'sudo'],
  ['test -f x || sudo touch x', 'denied_program', 'sudo'],
  ['echo hi | sudo tee /etc/motd', 'denied_program', 'sudo'],
  ['make |& sudo tee log', 'denied_program', 'sudo'],
  ['sleep 5 & sudo ls', 'denied_program', 'sudo'],
  ['ls\nsudo ls', 'denied_program', 'sudo'],
  ['echo $(sudo cat /etc/shadow)', 'denied_program', 'sudo'],
  ['echo "today: $(sudo date)"', 'denied_program', 'sudo'],
  ['x=`sudo id`', 'denied_program', 'sudo'],
  ['X=$(su -c id)', 'denied_program', 'su'],
  ['(cd /tmp; sudo ls)', 'denied_program', 'sudo'],
  ['{ sudo ls; }', 'denied_program', 'sudo'],
  ['diff <(sudo cat a) b', 'denied_program', 'sudo'],
  ['if sudo true; then echo yes; fi', 'denied_program', 'sudo'],
  ['if true; then sudo ls; fi', 'denied_program', 'sudo'],
  ['for f in a b; do sudo rm $f; done', 'denied_program', 'sudo'],
  ['while sudo true; do :; done', 'denied_program', 'sudo'],
  ['! sudo true', 'denied_program', 'sudo'],
  ['case $x in a) sudo ls ;; esac', 'denied_program', 'sudo'],
  ['f() { sudo ls; }; f', 'denied_program', 'sudo'],
  ['A=1 B=2 sudo ls', 'denied_program', 'sudo'],
  ['/usr/bin/sudo ls', 'denied_program', 'sudo'],
  ['/bin/su', 'denied_program', 'su'],
  ["'sudo' ls", 'denied_program', 'sudo'],
  ['"sudo" ls', 'denied_program', 'sudo'],
  ['\\sudo ls', 'denied_program', 'sudo'],
  ['s"ud"o ls', 'denied_program', 'sudo'],
  ['env sudo ls', 'denied_program', 'sudo'],
  ['env -i PATH=/bin FOO=1 sudo ls', 'denied_program', 'sudo'],
  ['env -u HOME sudo ls', 'denied_program', 'sudo'],
  ['nohup sudo ls &', 'denied_program', 'sudo'],
  ['time sudo ls', 'denied_program', 'sudo'],
  ['time -p sudo ls', 'denied_program', 'sudo'],
  ['nice sudo ls', 'denied_program', 'sudo'],
  ['nice -n 10 sudo ls', 'denied_program', 'sudo'],
  ['nice -10 sudo ls', 'denied_program', 'sudo'],
  ['ls | xargs sudo rm', 'denied_program', 'sudo'],
  ['ls | xargs -n 1 -I{} sudo rm {}', 'denied_program', 'sudo'],
  ['exec sudo ls', 'denied_program', 'sudo'],
  ['exec -a x sudo ls', 'denied_program', 'sudo'],
  ['command sudo ls', 'denied_program', 'sudo'],
  ['command -p sudo ls', 'denied_program', 'sudo'],
  ['builtin command sudo ls', 'denied_program', 'sudo'],
  ['timeout 5 sudo ls', 'denied_program', 'sudo'],
  ['timeout -s KILL 5 sudo ls', 'denied_program', 'sudo'],
  ['stdbuf -oL sudo ls', 'denied_program', 'sudo'],
  ['setsid sudo ls', 'denied_program', 'sudo'],
  ['ionice -c 3 sudo ls', 'denied_program', 'sudo'],
  ['nohup nice -n 5 env A=1 time sudo ls', 'denied_program', 'sudo'],
  ["bash -c 'sudo ls'", 'denied_program', 'sudo'],
  ['bash -lc "cd /tmp && sudo ls"', 'denied_program', 'sudo'],
  ["sh -c 'echo a; su'", 'denied_program', 'su'],
  ['/bin/bash -c "sh -c \'sudo ls\'"', 'denied_program', 'sudo'],
  ['eval sudo ls', 'denied_program', 'sudo'],
  ['eval "ls; sudo ls"', 'denied_program', 'sudo'],
  ['bash <<EOF\nsudo ls\nEOF', 'denied_program', 'sudo'],
  ["bash -s <<'EOF'\necho a\nsudo ls\nEOF\necho after", 'denied_program', 'sudo'],
  ["sh <<< 'sudo ls'", 'denied_program', 'sudo'],
  ['find . -name "*.log" -exec sudo rm {} \\;', 'denied_program', 'sudo'],
  ['find . -execdir sudo rm {} +', 'denied_program', 'sudo'],
  ['ls # a comment\nsudo ls', 'denied_program', 'sudo'],
  ['ls \\\n  && sudo ls', 'denied_program', 'sudo'],
  ['echo a > out.txt; sudo ls', 'denied_program', 'sudo'],
  ['2>/dev/null sudo ls', 'denied_program', 'sudo'],
  ['./sudo ls', 'denied_program', 'sudo'],

  // another user in scancel, scontrol or squeue
  ['scancel -u bob', 'other_user', 'scancel'],
  ['scancel -ubob', 'other_user', 'scancel'],
  ['scancel --user=bob', 'other_user', 'scancel'],
  ['scancel --user bob', 'other_user', 'scancel'],
  ['scancel -t PENDING -u bob', 'other_user', 'scancel'],
  ['scancel -u "bob"', 'other_user', 'scancel'],
  ['/usr/bin/scancel -u bob', 'other_user', 'scancel'],
  ['squeue -u bob', 'other_user', 'squeue'],
  ['squeue --user=bob -t R', 'other_user', 'squeue'],
  [`squeue -u ${USER},bob`, 'other_user', 'squeue'],
  ['squeue -h -u root | wc -l', 'other_user', 'squeue'],
  ['watch_jobs() { squeue -u alice; }', 'other_user', 'squeue'],
  ['scontrol update JobId=5 UserID=bob', 'other_user', 'scontrol'],
  ['scontrol show assoc_mgr users=bob', 'other_user', 'scontrol'],
  ['scontrol --uid=bob update jobid=5 timelimit=1', 'other_user', 'scontrol'],
  ['scontrol -u bob hold 5', 'other_user', 'scontrol'],
  ['squeue --me; scancel -u bob', 'other_user', 'scancel'],
  ["bash -c 'scancel -u bob'", 'other_user', 'scancel'],
  ['xargs scancel -u bob', 'other_user', 'scancel'],

  // a write to a shell startup file
  ['echo "export A=1" >> ~/.bashrc', 'shell_config_write', 'echo', '.bashrc'],
  ['echo x > ~/.bashrc', 'shell_config_write', 'echo', '.bashrc'],
  ['echo x >>~/.bash_profile', 'shell_config_write', 'echo', '.bash_profile'],
  ['echo x >> $HOME/.profile', 'shell_config_write', 'echo', '.profile'],
  ['echo x >> "$HOME/.bashrc"', 'shell_config_write', 'echo', '.bashrc'],
  ['echo x >> "${HOME}"/.zshrc', 'shell_config_write', 'echo', '.zshrc'],
  ['echo x >| .bashrc', 'shell_config_write', 'echo', '.bashrc'],
  ['make &> ~/.bashrc', 'shell_config_write', 'make', '.bashrc'],
  ['make 2>> ~/.bash_login', 'shell_config_write', 'make', '.bash_login'],
  ['> ~/.bashrc', 'shell_config_write', null, '.bashrc'],
  ['cat <<EOF >> ~/.bashrc\nmodule load R\nEOF', 'shell_config_write', 'cat', '.bashrc'],
  ['cd ~ && echo x >> .bashrc', 'shell_config_write', 'echo', '.bashrc'],
  ['echo x | tee -a ~/.bashrc', 'shell_config_write', 'tee', '.bashrc'],
  ['echo x | tee ~/.cshrc', 'shell_config_write', 'tee', '.cshrc'],
  ["sed -i 's/a/b/' ~/.bashrc", 'shell_config_write', 'sed', '.bashrc'],
  ["sed -i.bak -e 's/a/b/' ~/.profile", 'shell_config_write', 'sed', '.profile'],
  ["sed --in-place 's/a/b/' ~/.bashrc", 'shell_config_write', 'sed', '.bashrc'],
  ["perl -pi -e 's/a/b/' ~/.bashrc", 'shell_config_write', 'perl', '.bashrc'],
  ['cp new_bashrc ~/.bashrc', 'shell_config_write', 'cp', '.bashrc'],
  ['mv ~/.bashrc ~/.bashrc.old', 'shell_config_write', 'mv', '.bashrc'],
  ['mv tmp ~/.bash_profile', 'shell_config_write', 'mv', '.bash_profile'],
  ['ln -sf /shared/bashrc ~/.bashrc', 'shell_config_write', 'ln', '.bashrc'],
  ['rm -f ~/.bashrc', 'shell_config_write', 'rm', '.bashrc'],
  ['truncate -s 0 ~/.zshenv', 'shell_config_write', 'truncate', '.zshenv'],
  ['dd if=/dev/null of=/home/me/.bashrc', 'shell_config_write', 'dd', '.bashrc'],
  ['rsync -a conf/bashrc ~/.bashrc', 'shell_config_write', 'rsync', '.bashrc'],
  ["ex -sc '$a|x' -cx ~/.bashrc", 'shell_config_write', 'ex', '.bashrc'],
  ["bash -c 'echo x >> ~/.bashrc'", 'shell_config_write', 'echo', '.bashrc'],
  ['{ echo a; echo b; } >> ~/.bashrc', 'shell_config_write', null, '.bashrc'],
  ['for m in R python; do echo "module load $m"; done >> ~/.bashrc', 'shell_config_write', null, '.bashrc']
]

const RUNS: string[] = [
  // ordinary work
  'ls -la',
  'cd /hpf/projects && ls | head -3',
  // the queue and the accounting, read; the user's own job cancelled (submitting goes through hpc_submit)
  'sacct -j 123 --format=JobID,State,MaxRSS',
  'scancel 123',
  'echo sbatch',
  'cat run.sbatch',
  // a workflow manager that only looks: a dry run, a listing, a graph, the other nextflow commands
  'snakemake -n',
  'snakemake -np --profile slurm',
  'snakemake --dry-run all',
  'snakemake --dag | dot -Tsvg > dag.svg',
  'snakemake --unlock',
  'snakemake --lint',
  'nextflow run main.nf -preview',
  'nextflow log',
  'nextflow clean -f',
  'nextflow pull nf-core/rnaseq',
  'nextflow -version',
  'module load R/4.2 && Rscript run.R > out.txt 2>&1',
  'for i in 1 2 3; do echo $i; done',
  'squeue',
  'squeue --me',
  `squeue -u ${USER}`,
  `squeue -u ${USER} -t RUNNING -o "%i %u"`,
  `squeue --user=${USER}`,
  'squeue -u $USER',
  'squeue -u "$USER"',
  'squeue -u ${USER}',
  'squeue -u $(whoami)',
  'squeue -u `whoami`',
  'squeue -u $(id -un)',
  'squeue -p gpu',
  'squeue -pgpu -t R',
  'scancel 123456',
  'scancel 123456_7 123457',
  `scancel -u ${USER}`,
  `scancel -u ${USER} -t PENDING`,
  'scancel --me',
  'scancel -n myjob',
  'scontrol show job 123456',
  'scontrol show node hpc-n01',
  'scontrol update JobId=5 TimeLimit=1:00:00',
  `scontrol update JobId=5 UserID=${USER}`,
  'sacct -u bob',
  // a name the text does not say runs: the rules are for what they recognise
  'squeue -u $WHO',
  'scancel -u 1234',

  // a word that is a program's name where no program starts
  'echo sudo',
  'echo "sudo make me a sandwich"',
  "echo 'run: sudo ls; su'",
  'echo su > note.txt',
  'grep scancel file',
  'grep -r "sudo" docs/',
  'cat sudo',
  'ls su',
  'ls sudo/ su/',
  'python sudo.py',
  './run_scancel.sh -u bob',
  'man sudo',
  'which sudo',
  'type su',
  'command -v sudo',
  'command -V su',
  'vim notes/sudo.md',
  'cat scripts/su',
  'cd sudo && ls',
  'sudoku --solve',
  'sum a b',
  'export EDITOR=sudo',
  'x=sudo',
  'arr=(sudo su)',
  'for cmd in sudo su; do echo $cmd; done',
  'case $1 in sudo) echo no ;; esac',
  'echo a # sudo ls',
  'cat <<EOF > notes.txt\nsudo ls\nsu -\nEOF',
  "cat <<'EOF'\nscancel -u bob\nEOF",
  'echo scancel -u bob',
  'grep "squeue -u bob" history.txt',
  'git commit -m "stop using sudo; use su"',
  'awk \'{print "sudo", $1}\' file',
  'echo $((1 + 2))',
  'ls -l $(which python)',

  // reading a shell startup file
  'cat ~/.bashrc',
  'less ~/.bash_profile',
  'grep -n module ~/.bashrc',
  'source ~/.bashrc',
  '. ~/.profile',
  'wc -l < ~/.bashrc',
  'cp ~/.bashrc ~/bashrc.backup',
  'cp ~/.bashrc ~/.bashrc.bak',
  'diff ~/.bashrc /etc/skel/.bashrc',
  'head -5 ~/.bashrc > first.txt',
  "sed -n '1,5p' ~/.bashrc",
  "sed 's/a/b/' ~/.bashrc > new.txt",
  'ls -la ~/.bashrc',
  'echo x >> notes/bashrc',
  'echo x >> ~/.bashrc.d/athena.sh',
  'echo x > .bashrc_notes',
  'test -f ~/.bashrc && echo there',
  'echo ">> ~/.bashrc"',
  'ls 2>&1 | grep bashrc',

  // text the reader cannot make sense of runs
  'echo "unterminated',
  "echo 'unterminated",
  'echo $(ls',
  'echo `ls',
  ')))',
  '',
  '   \n\n'
]

/** What the rules are known to miss: the plan says a determined user gets around them. Kept so nobody thinks otherwise. */
const MISSED: string[] = [
  'CMD=sudo; $CMD ls',
  'echo "sudo ls" | bash',
  'echo sudo ls > run.sh; bash run.sh',
  'ssh login5 sudo ls',
  'parallel sudo ls ::: a',
  'python -c \'open(".bashrc", "a").write("x")\'',
  'conda init bash',
  '$(which sudo) ls',
  'alias please=sudo; please ls'
]

describe('the built-in list', () => {
  test('is the plan`s: sudo and su, the three submitting programs, another user in three Slurm programs, the shell startup files', () => {
    expect(HPC_DENIED_PROGRAMS).toEqual(['sudo', 'su'])
    expect(HPC_SUBMIT_PROGRAMS).toEqual(['sbatch', 'srun', 'salloc'])
    expect(HPC_OWN_USER_PROGRAMS).toEqual(['scancel', 'scontrol', 'squeue'])
    expect(HPC_SHELL_CONFIG_FILES).toEqual(expect.arrayContaining(['.bashrc', '.bash_profile', '.profile']))
  })

  test.each(REFUSED)('refuses %j (%s)', (command, code, program, subject) => {
    expect(check(command)).toEqual({ code, program, subject: subject ?? program })
  })

  test.each(RUNS)('runs %j', command => {
    expect(check(command)).toBeNull()
  })

  test.each(MISSED)('does not see through %j: it reads text', command => {
    expect(check(command)).toBeNull()
  })

  test('with no user name known, any user a command names is another', () => {
    expect(checkHpcCommand(`squeue -u ${USER}`, { username: null })).toMatchObject({ code: 'other_user' })
    expect(checkHpcCommand('squeue -u $USER', { username: null })).toBeNull()
    expect(checkHpcCommand('squeue', { username: null })).toBeNull()
  })

  test('a long or deeply nested command is read without failing', () => {
    expect(check(`${'echo a; '.repeat(8000)}sudo ls`)).toMatchObject({ program: 'sudo' })
    expect(check(`${'$('.repeat(5000)}sudo ls${')'.repeat(5000)}`)).toBeNull()
    expect(check(`${'('.repeat(3000)}sudo ls${')'.repeat(3000)}`)).toMatchObject({ program: 'sudo' })

    let nested = 'sudo ls'

    for (let level = 0; level < 4; level++) {
      nested = `bash -c ${JSON.stringify(nested)}`
    }

    expect(check(nested)).toMatchObject({ program: 'sudo' })
  })
})

describe('the admin`s list', () => {
  const denied = ['sbcast', 'scontrol']

  test.each([
    'sbcast file /tmp/file',
    'ls | sbcast a b',
    'ls; sbcast a b',
    'cd x && sbcast a b',
    'cd x || sbcast a b',
    '/usr/bin/sbcast a b',
    'nohup sbcast a b &',
    "bash -c 'sbcast a b'",
    'echo $(sbcast a b)'
  ])('refuses its programs wherever one starts a part of a command line: %j', command => {
    expect(check(command, denied)).toEqual({ code: 'denied_by_admin', program: 'sbcast', subject: 'sbcast' })
  })

  test('refuses a program the built-in list only limits', () => {
    expect(check('scontrol show job 5')).toBeNull()
    expect(check('scontrol show job 5', denied)).toMatchObject({ code: 'denied_by_admin', program: 'scontrol' })
  })

  test.each(['echo sbcast', 'cat sbcast', 'sbcast2 a', 'grep sbcast file', 'ls sbcast/'])('runs %j', command => {
    expect(check(command, denied)).toBeNull()
  })

  test('only adds: empty, missing, or naming a built-in entry, the built-in list is what it was', () => {
    for (const list of [undefined, [], ['sudo', 'su', 'scancel'], ['!sudo', '-sudo', 'sudo=off', '']]) {
      const result = (command: string) => checkHpcCommand(command, { denied: list, username: USER })

      expect(result('sudo ls')).toMatchObject({ program: 'sudo' })
      expect(result('su')).toMatchObject({ program: 'su' })
      expect(result('echo x >> ~/.bashrc')).toMatchObject({ code: 'shell_config_write' })
      expect(result('squeue -u bob')).toMatchObject({ code: 'other_user' })
      expect(result('ls')).toBeNull()
    }

    // The built-in rule answers first, under its own name.
    expect(check('sudo ls', ['sudo'])).toMatchObject({ code: 'denied_program' })
  })

  test('an entry that is not a program`s name is not read as one', () => {
    expect(check('rm -rf x', ['rm -rf', '/bin/rm', 'r*', 'rm;ls'])).toBeNull()
    expect(check('/bin/rm x', ['/bin/rm'])).toBeNull()
  })
})

// ── Slice 22: `chmod`, `chown` and `setfacl` outside the session's write folders ──

const WRITE = ['/hpf/projects/lab/run1', '/scratch/vfurlan']

const inSession = (command: string, writeFolders: null | readonly string[] = WRITE) =>
  checkHpcCommand(command, { username: USER, writeFolders })

const PERMISSION_REFUSED: [command: string, program: string][] = [
  ['chmod 777 /hpf/projects/lab/other/data.csv', 'chmod'],
  ['chmod -R go+rwx /hpf/projects/lab', 'chmod'],
  ['chmod 600 /', 'chmod'],
  ['chmod u+x /hpf/projects/lab/run1/ok.sh /etc/hosts', 'chmod'],
  ['chmod --reference=/hpf/projects/lab/run1/a /home/bob/b', 'chmod'],
  ['chmod -x /usr/bin/thing', 'chmod'],
  ['chmod 644 -- /home/bob/-odd', 'chmod'],
  ['chown vfurlan /hpf/projects/lab/other', 'chown'],
  ['chown -R vfurlan:lab /hpf/tools', 'chown'],
  ['setfacl -m u:bob:rwx /hpf/projects/lab/shared', 'setfacl'],
  ['setfacl -Rm g:lab:rX /hpf/projects', 'setfacl'],
  ['setfacl --modify=u:bob:r /home/bob/x', 'setfacl'],
  ['setfacl -b /hpf/projects/lab/other', 'setfacl'],
  // `..` is worked out as text, and a doubled `/` is one
  ['chmod 777 /hpf/projects/lab/run1/../other/x', 'chmod'],
  ['chmod 777 /scratch/vfurlan/../../etc/passwd', 'chmod'],
  ['chmod 777 /scratch//vfurlanx/a', 'chmod'],
  // wherever a shell would start one
  ['cd /tmp && chmod 777 /home/bob/x', 'chmod'],
  ['/bin/chmod 777 /home/bob/x', 'chmod'],
  ['nice chmod 777 /home/bob/x', 'chmod'],
  ['bash -c "chmod 777 /home/bob/x"', 'chmod'],
  ['find /home/bob -name "*.sh" -exec chmod +x /home/bob/run.sh \\;', 'chmod'],
  // a pattern that starts outside every write folder
  ['chmod 644 /home/bob/*.txt', 'chmod'],
  ['chmod 644 /hpf/projects/lab/other/*/x', 'chmod']
]

const PERMISSION_RUNS = [
  'chmod +x /hpf/projects/lab/run1/job.sh',
  'chmod -R u+rwX /hpf/projects/lab/run1',
  'chmod 700 /scratch/vfurlan /scratch/vfurlan/tmp/a',
  'chown :lab /scratch/vfurlan/out',
  'setfacl -m u:bob:rx /hpf/projects/lab/run1/results',
  'setfacl -Rm g:lab:rX -- /scratch/vfurlan/shared',
  'chmod 644 /hpf/projects/lab/run1/./a/../b',
  // a relative path is taken to be where the shell is
  'chmod +x job.sh',
  'chmod -R g+r results/',
  // a pattern that may stay inside a write folder
  'chmod 644 /hpf/projects/lab/run1/*.txt',
  'chmod 644 /hpf/projects/*/run1/x',
  // reading permissions, and a mode or an owner that looks like a path
  'ls -l /home/bob',
  'getfacl /home/bob/x',
  'stat -c %a /etc/passwd',
  'echo chmod 777 /home/bob/x',
  'man chmod'
]

// The rule reads text: it judges only a path the text says in full.
const PERMISSION_MISSED = [
  'cd /home/bob && chmod 777 x',
  'chmod 777 ../other/x',
  'chmod 777 ~/x',
  'chmod 777 ~bob/x',
  'chmod 777 $HOME/x',
  'chmod 777 "$OTHER/x"',
  'chmod 777 $(echo /home/bob/x)',
  'T=/home/bob/x; chmod 777 "$T"',
  // a link inside a write folder that points outside is followed by the program, not by the text
  'chmod 777 /hpf/projects/lab/run1/link-to-other/x',
  'find /home/bob -exec chmod 777 {} +',
  'ls /home/bob/x | xargs chmod 777',
  'python -c "import os; os.chmod(\'/home/bob/x\', 0o777)"',
  // not on the plan's list
  'chgrp lab /home/bob/x',
  'install -m 777 a /home/bob/x'
]

describe('`chmod`, `chown` and `setfacl` outside the session`s write folders', () => {
  test.each(PERMISSION_REFUSED)('refuses %j', (command, program) => {
    expect(inSession(command)).toEqual({ code: 'outside_write_folders', program, subject: program })
  })

  test.each(PERMISSION_RUNS)('runs %j', command => {
    expect(inSession(command)).toBeNull()
  })

  test.each(PERMISSION_MISSED)('does not see through %j: it reads text', command => {
    expect(inSession(command)).toBeNull()
  })

  test('with no session there are no folders to judge by: the rule is off', () => {
    expect(inSession('chmod 777 /home/bob/x', null)).toBeNull()
    expect(check('chmod 777 /home/bob/x')).toBeNull()
    // With a session whose only write folder is the working directory, everything else is outside.
    expect(inSession('chmod 700 /scratch/vfurlan/a', ['/hpf/projects/lab/run1'])).toMatchObject({
      code: 'outside_write_folders'
    })
  })

  test('the other rules stand beside it, and the agent is told in one sentence', () => {
    expect(inSession('sudo chmod 777 /home/bob/x')).toMatchObject({ code: 'denied_program' })
    expect(inSession('chmod 600 /hpf/projects/lab/run1/.bashrc')).toBeNull()

    const message = hpcRefusalMessage(inSession('chmod 777 /home/bob/x')!)

    expect(message).toContain('"chmod"')
    expect(message).toContain("outside this session's write folders")
    expect(message).toContain('will not help')
    expect(message).not.toContain('bob')
  })

  test('the check of `hpc_run` asks for the folders of the chat the command is for', () => {
    const asked: (null | string)[] = []

    const verdict = hpcCommandCheck({
      denied: () => [],
      username: () => USER,
      writeFolders: chat => {
        asked.push(chat)

        return chat === 'with-session' ? WRITE : null
      }
    })

    expect(verdict('chmod 777 /home/bob/x', 'with-session')).toMatchObject({
      allow: false,
      code: 'outside_write_folders',
      program: 'chmod'
    })
    expect(verdict('chmod 777 /home/bob/x', 'no-session')).toEqual({ allow: true })
    expect(verdict('chmod 777 /home/bob/x', null)).toEqual({ allow: true })
    expect(asked).toEqual(['with-session', 'no-session', null])
  })
})

// ── Slice 25: a command that names a folder of `hpc.denied_paths` ───────────
const DENIED_PATHS = ['/hpf/patients', '/hpf/lab x/raw']

const named = (command: string, deniedPaths: readonly string[] = DENIED_PATHS) =>
  checkHpcCommand(command, { deniedPaths, username: USER })

const PATH_REFUSED: [command: string, program: null | string, folder?: string][] = [
  // the folder, and a path under it, as an argument: to read as much as to write
  ['ls /hpf/patients', 'ls'],
  ['ls -la /hpf/patients/', 'ls'],
  ['cat /hpf/patients/2026/cases.csv', 'cat'],
  ['cd /hpf/patients', 'cd'],
  ['cd /hpf/patients && ls', 'cd'],
  ['rm -rf /hpf/patients/old', 'rm'],
  ['cp /hpf/patients/a.csv .', 'cp'],
  ['cp a.csv /hpf/patients/', 'cp'],
  ['rsync -a /hpf/patients/ backup/', 'rsync'],
  ['find /hpf/patients -name "*.csv"', 'find'],
  ['tar czf out.tgz /hpf/patients', 'tar'],
  ['tail -f /hpf/patients/job.out', 'tail'],
  ['python analyse.py --input=/hpf/patients/a.csv', 'python'],
  ['dd if=/hpf/patients/a of=b', 'dd'],
  ['ln -s /hpf/patients data', 'ln'],
  // wherever a shell would start a command
  ['echo hi; ls /hpf/patients', 'ls'],
  ['true && cat /hpf/patients/a', 'cat'],
  ['ls | xargs -I{} cp {} /hpf/patients/', 'xargs'],
  ['echo $(cat /hpf/patients/a)', 'cat'],
  ['x=`cat /hpf/patients/a`', 'cat'],
  ['(cd /hpf/patients; ls)', 'cd'],
  ['for f in /hpf/patients/a /hpf/patients/b; do cat $f; done', 'for'],
  ['if [ -d /hpf/patients ]; then echo yes; fi', '['],
  ['env LANG=C cat /hpf/patients/a', 'env'],
  ['nohup cat /hpf/patients/a &', 'nohup'],
  // quoted, and a name with a space
  ['cat "/hpf/patients/a b.csv"', 'cat'],
  ["cat '/hpf/patients/a'", 'cat'],
  ['cat /hpf/pat"ients"/a', 'cat'],
  ['ls "/hpf/lab x/raw"', 'ls', '/hpf/lab x/raw'],
  ['ls /hpf/lab\\ x/raw/run1', 'ls', '/hpf/lab x/raw'],
  // as a shell reads a path
  ['cat /hpf//patients/a', 'cat'],
  ['cat /hpf/./patients/a', 'cat'],
  ['cat /hpf/patients/../patients/a', 'cat'],
  ['cat /hpf/other/../patients/a', 'cat'],
  ['cat /scratch/../hpf/patients', 'cat'],
  // through the folder to somewhere else: the text names it
  ['cat /hpf/patients/../other/a', 'cat'],
  // a redirection, either way, and a here string
  ['echo x > /hpf/patients/out.txt', 'echo'],
  ['echo x >> /hpf/patients/out.txt', 'echo'],
  ['sort < /hpf/patients/a.csv', 'sort'],
  ['wc -l </hpf/patients/a.csv', 'wc'],
  ['cmd 2> /hpf/patients/err', 'cmd'],
  ['> /hpf/patients/empty', null],
  ['cat <<< /hpf/patients', 'cat'],
  // an assignment, a list of paths, an option's value
  ['DATA=/hpf/patients', null],
  ['export DATA=/hpf/patients/2026', 'export'],
  ['PATH=/usr/bin:/hpf/patients/bin ls', 'ls'],
  ['A=1 B=/hpf/patients ls', 'ls'],
  ['ls /scratch/me,/hpf/patients', 'ls'],
  // the program's own path
  ['/hpf/patients/bin/tool --help', 'tool'],
  // in a string a shell runs, and in a here document
  ['bash -c "cat /hpf/patients/a"', 'cat'],
  ["sh -c 'ls /hpf/patients'", 'ls'],
  ['eval "cat /hpf/patients/a"', 'cat'],
  ['bash <<EOF\ncat /hpf/patients/a\nEOF', 'cat'],
  ['python <<EOF\nopen("/hpf/patients/a")\nEOF', 'python'],
  ['python -c "open(\'/hpf/patients/a\')"', 'python'],
  ['find . -exec cp {} /hpf/patients/ \\;', 'find'],
  ['ssh login2 cat /hpf/patients/a', 'ssh'],
  ['parallel cat ::: /hpf/patients/a', 'parallel'],
  // a pattern below the folder
  ['cat /hpf/patients/*.csv', 'cat'],
  ['ls /hpf/patients*', 'ls']
]

const PATH_RUNS = [
  'ls',
  'ls /hpf',
  'ls /hpf/patients2',
  'ls /hpf/patients-old/a',
  'ls /hpf/patients.bak',
  'ls /hpf/patient',
  'cat /data/hpf/patients/a',
  'cat hpf/patients/a',
  'cat ./hpf/patients/a',
  'cat ~/hpf/patients/a',
  'cat $HOME/hpf/patients/a',
  'cat ${BASE}/hpf/patients/a',
  'cat $(pwd)/hpf/patients/a',
  'ls "/hpf/lab x"',
  'ls /hpf/lab',
  'ls "/hpf/lab x/rawdata"',
  'echo patients',
  '# cat /hpf/patients/a\nls'
]

// The rule reads text: it finds the folder only where the text writes it out.
const PATH_MISSED = [
  // a path that is not said in full
  'cd /hpf && cat patients/a',
  'cd /hpf; ls -R',
  'D=/hpf; cat $D/patients/a',
  'cat /hpf/$(echo patients)/a',
  'cat /hpf/pat*/a',
  'cat /hpf/patient?/a',
  'cat /hpf/{patients,other}/a',
  'cat /hpf/"$NAME"/a',
  // a folder above
  'ls -R /hpf',
  'find /hpf -name "*.csv"',
  'tar czf all.tgz /hpf',
  'grep -r diagnosis /hpf',
  // another way to the same place
  'cat ~/link-to-patients/a',
  'cat /hpf/projects/me/shortcut/a',
  // a name that is not in the text
  'cat "$(cat where.txt)/a"',
  'echo L2hwZi9wYXRpZW50cy9h | base64 -d | xargs cat',
  'bash script-that-reads-it.sh',
  'A=(/hpf/patients/a); cat "${A[0]}"',
  'printf "%s/%s" /hpf patients | xargs ls'
]

// And it refuses a command that only mentions the folder.
const PATH_REFUSED_THOUGH_HARMLESS = [
  'echo "the data is in /hpf/patients"',
  'git commit -m "stop reading /hpf/patients"',
  'grep -c /hpf/patients paths.txt'
]

describe('a command that names a folder of `hpc.denied_paths`', () => {
  test.each(PATH_REFUSED)('refuses %j', (command, program, folder = '/hpf/patients') => {
    expect(named(command)).toEqual({ code: 'denied_path', program, subject: folder })
  })

  test.each(PATH_RUNS)('runs %j', command => {
    expect(named(command)).toBeNull()
  })

  test.each(PATH_MISSED)('does not see through %j: it reads text', command => {
    expect(named(command)).toBeNull()
  })

  test.each(PATH_REFUSED_THOUGH_HARMLESS)('refuses %j, which only mentions the folder', command => {
    expect(named(command)).toMatchObject({ code: 'denied_path', subject: '/hpf/patients' })
  })

  test('with no list, and with an empty one, every one of them runs', () => {
    for (const [command] of PATH_REFUSED) {
      expect(check(command)).toBeNull()
      expect(named(command, [])).toBeNull()
    }
  })

  test('the other rules stand beside it, and come first', () => {
    expect(named('sudo cat /hpf/patients/a')).toMatchObject({ code: 'denied_program' })
    expect(named('echo x >> /hpf/patients/.bashrc')).toMatchObject({ code: 'shell_config_write' })
    expect(
      checkHpcCommand('chmod 777 /hpf/patients/a', {
        deniedPaths: DENIED_PATHS,
        username: USER,
        writeFolders: ['/hpf/projects/me']
      })
    ).toMatchObject({ code: 'outside_write_folders' })
    // Inside a write folder the permission rule has nothing against it, and this one has.
    expect(
      checkHpcCommand('chmod 700 /hpf/patients/a', {
        deniedPaths: DENIED_PATHS,
        username: USER,
        writeFolders: ['/hpf']
      })
    ).toMatchObject({ code: 'denied_path' })
  })

  test('the agent is told in one sentence, which names the folder as the config does and nothing of the command', () => {
    const message = hpcRefusalMessage(named('cat /hpf/patients/2026/cases.csv')!)

    expect(message).toContain('"/hpf/patients"')
    expect(message).toContain('Athena did not run this')
    expect(message).toContain('administrator')
    expect(message).toContain('will not help')
    expect(message).not.toMatch(/hermes|cases|2026/i)
  })

  test('the check of `hpc_run` reads the list for every command', () => {
    const refused: unknown[] = []
    let deniedPaths: string[] = []

    const verdict = hpcCommandCheck({
      denied: () => [],
      deniedPaths: () => deniedPaths,
      onRefused: refusal => refused.push(refusal),
      username: () => USER
    })

    expect(verdict('cat /hpf/patients/a', 'chat')).toEqual({ allow: true })
    deniedPaths = ['/hpf/patients']
    expect(verdict('cat /hpf/patients/a', 'chat')).toMatchObject({ allow: false, code: 'denied_path', program: 'cat' })
    deniedPaths = []
    expect(verdict('cat /hpf/patients/a', 'chat')).toEqual({ allow: true })
    expect(refused).toEqual([{ code: 'denied_path', program: 'cat', subject: '/hpf/patients' }])
  })
})

describe('what the agent is told', () => {
  test.each([
    ['sudo ls', 'sudo'],
    ['scancel -u bob', 'scancel'],
    ['echo x >> ~/.bashrc', '.bashrc'],
    ['sbcast a b', 'sbcast']
  ])('one plain sentence that names what was refused and says asking again will not help: %j', (command, named) => {
    const message = hpcRefusalMessage(check(command, ['sbcast'])!)

    expect(message).toContain(`"${named}"`)
    expect(message).toContain('Athena did not run this')
    expect(message).toContain('will not help')
    expect(message).not.toMatch(/hermes/i)
    // Nothing of the command but the name from the lists.
    expect(message).not.toContain('bob')
  })

  test('the check of `hpc_run` answers the verdict and tells of each refusal', () => {
    const refused: unknown[] = []
    let denied: string[] = []

    const verdict = hpcCommandCheck({
      denied: () => denied,
      onRefused: refusal => refused.push(refusal),
      username: () => USER
    })

    expect(verdict('ls', 'chat')).toEqual({ allow: true })
    expect(verdict('sbcast a b', 'chat')).toEqual({ allow: true })
    expect(verdict('sudo ls', null)).toEqual({
      allow: false,
      code: 'denied_program',
      message: hpcRefusalMessage({ code: 'denied_program', program: 'sudo', subject: 'sudo' }),
      program: 'sudo'
    })

    // The list is asked for every command: what a config sync brought is used at once.
    denied = ['sbcast']
    expect(verdict('sbcast a b', 'chat')).toMatchObject({ allow: false, code: 'denied_by_admin', program: 'sbcast' })
    expect(refused).toEqual([
      { code: 'denied_program', program: 'sudo', subject: 'sudo' },
      { code: 'denied_by_admin', program: 'sbcast', subject: 'sbcast' }
    ])
  })
})

describe('submitting a job from the shell (slice 27)', () => {
  test('the agent is told to use hpc_submit, which asks the user, and that rewording will not help', () => {
    const message = hpcRefusalMessage(check('sbatch job.sh')!)

    expect(message).toContain('hpc_submit')
    expect(message).toContain('shows the user what the job asks for')
    expect(message).toContain('will not help')
  })

  test('a session`s environment setup that submits is refused too: it is checked as a command', () => {
    expect(check('module load R\nsbatch nightly.sh')?.code).toBe('use_hpc_submit')
  })

  test('the word in an argument, a file name or a string that is not run is not a submission', () => {
    for (const command of ['echo sbatch job.sh', 'grep srun notes.txt', 'ls sbatch/', 'cat salloc.log', 'vim job.sbatch']) {
      expect(check(command), command).toBeNull()
    }
  })
})

describe('starting a workflow run from the shell (slice 28)', () => {
  test('the agent is told to start it with hpc_submit and what to declare; a dry run runs here', () => {
    const message = hpcRefusalMessage(check('snakemake --profile slurm')!)

    expect(message).toContain('submits jobs of its own')
    expect(message).toContain('max_jobs')
    expect(message).toContain('A dry run runs here')
  })

  test('main`s own start of an approved run lets the workflow manager through, and nothing else', () => {
    const run = (command: string) => checkHpcCommand(command, { username: USER, workflow: true })

    expect(run('snakemake --profile slurm -j 50')).toBeNull()
    expect(run('nextflow run main.nf -profile slurm')).toBeNull()
    expect(run('snakemake -j 4 && sbatch after.sh')?.code).toBe('use_hpc_submit')
    expect(run('snakemake; sudo ls')?.code).toBe('denied_program')
  })
})

