const fs = require('node:fs');
const path = require('node:path');
const { isIP } = require('node:net');
const q = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
const write = (file, value, mode = '644') => `printf %s ${q(Buffer.from(value).toString('base64'))} | base64 -d > ${q(file)}\nchmod ${mode} ${q(file)}\n`;
const apt = packages => `export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a UCF_FORCE_CONFFOLD=1\napt-get -o DPkg::Lock::Timeout=300 -o APT::Update::Error-Mode=any update\napt-get -y -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confold install ${packages}\n`;
const flags = ['utilities','swap','firewall','php','node','mysql','redis','memcached','workers','automaticUpdates','logRotation','aws','mongodb','deployKey','hideMotd','preferIPv4','nginxTuning','mail','sshHardening','systemUpgrade'];
function serviceOptions(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid host service options.');
  const result = Object.fromEntries(flags.map(key => [key, raw[key] === true]));
  const string = (key, fallback, regex) => { const value = raw[key] ?? fallback; if (typeof value !== 'string' || !regex.test(value)) throw new Error('Invalid ' + key + '.'); result[key] = value; };
  string('timezone','UTC', /^[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+){0,3}$/);
  string('hostname','', /^(?:[a-z0-9][a-z0-9.-]{0,62})?$/);
  string('appUser','forge', /^[a-z_][a-z0-9_-]{0,30}$/);
  if (['root','daemon','www-data','nobody'].includes(result.appUser)) throw new Error('Choose a dedicated application user.');
  string('gitName','', /^[^\x00-\x1f\x7f]{0,120}$/);
  string('gitEmail','', /^(?:[^\s@]+@[^\s@]+\.[^\s@]+)?$/);
  if (result.php) { string('phpVersion','8.5', /^8\.[345]$/); result.phpExtras = raw.phpExtras === true; }
  if (result.node) { string('nodeVersion','22', /^(22|24|26)$/); result.nodeTools = raw.nodeTools === true; }
  if (result.swap) { result.swapGiB = Number(raw.swapGiB ?? 1); if (![1,2,4,8].includes(result.swapGiB)) throw new Error('Swap must be 1, 2, 4, or 8 GiB.'); }
  if (result.mysql) {
    string('databaseName','transformable', /^[a-z][a-z0-9_]{0,47}$/);
    string('databaseUser','transformable', /^[a-z][a-z0-9_]{0,30}$/);
    string('databasePassword','', /^[^\x00-\x1f\x7f]{16,256}$/);
  }
  string('trustedProxies','', /^[a-fA-F0-9:./\s]{0,4096}$/);
  for (const cidr of result.trustedProxies.split(/\s+/).filter(Boolean)) {
    const [address, bits, extra] = cidr.split('/'); const version = isIP(address);
    if (!version || extra || (bits !== undefined && (!/^\d+$/.test(bits) || Number(bits) > (version === 4 ? 32 : 128)))) throw new Error('Invalid trusted proxy CIDR.');
  }
  string('sourceHost','', /^(?:[a-z0-9][a-z0-9.-]{0,252})?$/);
  if (result.sourceHost) string('sourceFingerprint','', /^SHA256:[A-Za-z0-9+/]{43}=?$/);
  if (result.aws) { string('awsVersion','', /^2\.\d+\.\d+$/); string('awsSha256','', /^[a-fA-F0-9]{64}$/); }
  return result;
}
function optionalServiceStages(raw, sshPort = 22) {
  const o = serviceOptions(raw), stages = [];
  const add = (name, source) => stages.push({ name, source });
  const user = o.appUser;
  add('Host identity and application user', `test -e /usr/share/zoneinfo/${o.timezone}\ntimedatectl set-timezone ${q(o.timezone)}\nid ${q(user)} >/dev/null 2>&1 || useradd -m -s /bin/bash ${q(user)}\ninstall -d -m 0700 -o ${q(user)} -g ${q(user)} /home/${user}/.ssh\n` + (o.hostname ? `hostnamectl set-hostname ${q(o.hostname)}\n` : '') + (o.hideMotd ? `touch /root/.hushlogin /home/${user}/.hushlogin\n` : '') + (o.preferIPv4 ? `grep -q '^precedence ::ffff:0:0/96  100$' /etc/gai.conf || echo 'precedence ::ffff:0:0/96  100' >> /etc/gai.conf\n` : ''));
  if (o.gitName || o.gitEmail) add('Git identity', apt('git') + (o.gitName ? `runuser -u ${q(user)} -- git config --global user.name ${q(o.gitName)}\n` : '') + (o.gitEmail ? `runuser -u ${q(user)} -- git config --global user.email ${q(o.gitEmail)}\n` : ''));
  if (o.sshHardening) add('SSH key authentication', `install -d -m 0755 /etc/ssh/sshd_config.d\nold=$(mktemp)\nif [ -f /etc/ssh/sshd_config.d/49-transformable.conf ]; then cp /etc/ssh/sshd_config.d/49-transformable.conf "$old"; had_old=1; else had_old=0; fi\n` + write('/etc/ssh/sshd_config.d/49-transformable.conf', 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nMaxStartups 30:30:100\nLoginGraceTime 30\n') + 'if ! sshd -t; then if [ "$had_old" = 1 ]; then cp "$old" /etc/ssh/sshd_config.d/49-transformable.conf; else rm /etc/ssh/sshd_config.d/49-transformable.conf; fi; rm "$old"; exit 1; fi\nrm "$old"\nsystemctl reload ssh\n');
  if (o.systemUpgrade) {
    const recipe = require('./updates.cjs').recipe;
    add('System package upgrades', `if printf %s ${q(Buffer.from(recipe).toString('base64'))} | base64 -d | bash; then :; else status=$?; if [ "$status" = 10 ]; then echo 'Package upgrades completed. Reboot required.'; else exit "$status"; fi; fi\n`);
  }
  if (o.utilities) add('Build and operational utilities', apt('acl build-essential git jq ncdu net-tools python3 python3-pip rsyslog sqlite3 unzip uuid-runtime whois zip zsh libmagickwand-dev libpcre2-dev libpng-dev'));
  if (o.mail) add('Local mail transport', apt('sendmail'));
  if (o.swap) add('Swap', `if ! swapon --show=NAME --noheadings | grep -q .; then
if [ -e /swapfile ]; then echo 'Existing inactive /swapfile requires manual review.'; exit 1; fi
test "$(df -Pk / | awk 'NR==2 {print $4}')" -gt ${o.swapGiB * 1048576 + 2097152}
# ext4 is qualified here; do not create an incompatible swap file on other filesystems.
test "$(findmnt -n -o FSTYPE /)" = ext4 || { echo 'Automatic swap requires ext4.'; exit 1; }
fallocate -l ${o.swapGiB}G /swapfile
chmod 600 /swapfile
mkswap /swapfile
swapon /swapfile
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
` + write('/etc/sysctl.d/90-transformable-swap.conf', 'vm.swappiness=30\nvm.vfs_cache_pressure=50\n') + 'sysctl -p /etc/sysctl.d/90-transformable-swap.conf\n');
  if (o.firewall) {
    const port = Number(sshPort || 22); if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SSH port.');
    add('Firewall', apt('ufw fail2ban') + `ssh_port=\${TD_SSH_PORT:-${port}}\ncase "$ssh_port" in ''|*[!0-9]*) echo 'Cannot determine SSH daemon port'; exit 1;; esac\nufw allow "$ssh_port"/tcp\nufw allow 80/tcp\nufw allow 443/tcp\nufw --force enable\nsystemctl enable --now fail2ban\nufw status\n`);
  }
  if (o.php) {
    const v = o.phpVersion;
    add('PHP and Composer', apt('curl ca-certificates gnupg') + `php_work=$(mktemp -d)
trap 'rm -rf "$php_work"' EXIT
curl -fsSL https://packages.sury.org/debsuryorg-archive-keyring.deb -o "$php_work/keyring.deb"
dpkg -i "$php_work/keyring.deb"
. /etc/os-release
printf 'deb [signed-by=/usr/share/keyrings/debsuryorg-archive-keyring.gpg] https://packages.sury.org/php/ %s main\\n' "$VERSION_CODENAME" > /etc/apt/sources.list.d/transformable-php.list
` + apt(['fpm','cli','pgsql','sqlite3','gd','curl','mysql','mbstring','xml','zip','bcmath','soap','intl','readline','gmp','imagick','redis','memcached','msgpack','igbinary', ...(o.phpExtras ? ['dev','imap','swoole'] : [])].map(ext => `php${v}-${ext}`).join(' ')) + write(`/etc/php/${v}/cli/conf.d/99-transformable.ini`, 'error_reporting=E_ALL\ndisplay_errors=On\ncgi.fix_pathinfo=0\nmemory_limit=512M\ndate.timezone=UTC\nsession.upload_progress.enabled=Off\n') + write(`/etc/php/${v}/fpm/conf.d/99-transformable.ini`, 'error_reporting=E_ALL\ndisplay_errors=Off\ncgi.fix_pathinfo=0\nmemory_limit=512M\ndate.timezone=UTC\nsession.upload_progress.enabled=Off\n') + `sed -i 's/^user = .*/user = ${user}/;s/^group = .*/group = ${user}/;s/^listen.owner = .*/listen.owner = ${user}/;s/^listen.group = .*/listen.group = ${user}/' /etc/php/${v}/fpm/pool.d/www.conf
php-fpm${v} -t
systemctl enable --now php${v}-fpm
systemctl reload php${v}-fpm
if [ ! -x /usr/local/bin/composer ]; then
work=$(mktemp -d)
curl -fsSL https://getcomposer.org/installer -o "$work/installer.php"
expected=$(curl -fsSL https://composer.github.io/installer.sig)
actual=$(php${v} -r 'echo hash_file("sha384", $argv[1]);' "$work/installer.php")
test "$expected" = "$actual"
php${v} "$work/installer.php" --install-dir=/usr/local/bin --filename=composer
rm -rf "$work"
fi
php${v} --version
/usr/local/bin/composer --version
`);
  }
  if (o.node) {
    // Reuse the maintained installer; root does not need its sudo wrapper.
    let source = fs.readFileSync(path.join(__dirname, 'scripts', `node-${o.nodeVersion}-upgrade.sh`), 'utf8').replaceAll('sudo -E bash', 'bash').replaceAll('sudo apt-get', 'apt-get');
    if (o.nodeTools) source += '\nnpm install -g pm2 gulp yarn pnpm bun\n';
    add('Node.js ' + o.nodeVersion, source);
  }
  if (o.mysql) {
    const sql = value => value.replaceAll('\\','\\\\').replaceAll("'", "''");
    const script = `SET SESSION sql_mode='';\nCREATE DATABASE IF NOT EXISTS \`${o.databaseName}\`;\nCREATE USER IF NOT EXISTS '${o.databaseUser}'@'localhost' IDENTIFIED BY '${sql(o.databasePassword)}';\nGRANT ALL PRIVILEGES ON \`${o.databaseName}\`.* TO '${o.databaseUser}'@'localhost';\n`;
    add('MySQL database (Ubuntu package)', apt('mysql-server') + 'systemctl enable --now mysql\n' + write('/etc/mysql/mysql.conf.d/99-transformable.cnf', '[mysqld]\nbind-address=127.0.0.1\n') + `printf %s ${q(Buffer.from(script).toString('base64'))} | base64 -d | mysql --protocol=socket
systemctl restart mysql
mysqladmin --protocol=socket ping
`);
  }
  if (o.redis) add('Redis (localhost)', apt('redis-server') + "sed -i 's/^bind .*/bind 127.0.0.1 -::1/;s/^protected-mode .*/protected-mode yes/' /etc/redis/redis.conf\nsystemctl enable --now redis-server\nsystemctl restart redis-server\nredis-cli ping | grep -qx PONG\n");
  if (o.memcached) add('Memcached (localhost)', apt('memcached') + "sed -i 's/^-l .*/-l 127.0.0.1/' /etc/memcached.conf\nsystemctl enable --now memcached\nsystemctl restart memcached\nsystemctl is-active --quiet memcached\n");
  if (o.mongodb) add('MongoDB', fs.readFileSync(path.join(__dirname,'scripts/mongodb-installation.sh'),'utf8'));
  if (o.workers) add('Supervisor workers', apt('supervisor') + 'systemctl enable --now supervisor\nsupervisorctl status\n');
  if (o.automaticUpdates) add('Automatic security updates', apt('unattended-upgrades') + write('/etc/apt/apt.conf.d/52transformable-unattended-upgrades', 'Unattended-Upgrade::Allowed-Origins { "${distro_id}:${distro_codename}-security"; };\n') + write('/etc/apt/apt.conf.d/20transformable-periodic', 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Download-Upgradeable-Packages "1";\nAPT::Periodic::AutocleanInterval "7";\nAPT::Periodic::Unattended-Upgrade "1";\n') + 'systemctl enable --now apt-daily.timer apt-daily-upgrade.timer\n');
  if (o.logRotation) add('Log retention', apt('logrotate') + write('/etc/logrotate.d/transformable-desktop', '/var/lib/transformable-desktop/runs/*/output.log {\n daily\n rotate 14\n maxsize 100M\n missingok\n notifempty\n compress\n copytruncate\n}\n') + 'logrotate --debug /etc/logrotate.conf >/dev/null\nsystemctl enable --now logrotate.timer\n');
  if (o.deployKey) add('Application deploy key', `if [ ! -e /home/${user}/.ssh/id_ed25519 ]; then runuser -u ${q(user)} -- ssh-keygen -t ed25519 -N '' -f /home/${user}/.ssh/id_ed25519; fi\nchmod 600 /home/${user}/.ssh/id_ed25519\n`);
  if (o.sourceHost) add('Pinned source-control host', `key_file=$(mktemp)\ntrap 'rm -f "$key_file"' EXIT\nssh-keyscan -t ed25519 ${q(o.sourceHost)} > "$key_file"\nssh-keygen -lf "$key_file" -E sha256 | awk '{print $2}' | grep -Fx ${q(o.sourceFingerprint)}\nif ssh-keygen -F ${q(o.sourceHost)} -f /home/${user}/.ssh/known_hosts >/dev/null 2>&1; then\nssh-keygen -F ${q(o.sourceHost)} -f /home/${user}/.ssh/known_hosts | ssh-keygen -lf - -E sha256 | awk '{print $2}' | grep -Fx ${q(o.sourceFingerprint)}\nelse cat "$key_file" >> /home/${user}/.ssh/known_hosts; fi\nchown ${q(user)}:${q(user)} /home/${user}/.ssh/known_hosts\nchmod 600 /home/${user}/.ssh/known_hosts\n`);
  if (o.trustedProxies.trim()) add('Trusted reverse proxies', write('/etc/nginx/conf.d/transformable-proxies.conf', o.trustedProxies.split(/\s+/).filter(Boolean).map(cidr => 'set_real_ip_from '+cidr+';').join('\n')+'\nreal_ip_header X-Forwarded-For;\nreal_ip_recursive on;\n')+'nginx -t\nsystemctl reload nginx\n');
  if (o.nginxTuning) add('Nginx default host and upload limit', write('/etc/nginx/conf.d/transformable-upload.conf', 'client_max_body_size 64m;\n') + `if [ ! -e /etc/nginx/sites-available/td-catch-all ]; then
` + write('/etc/nginx/sites-available/td-catch-all', 'server { listen 80 default_server; listen [::]:80 default_server; server_name _; return 444; }\n') + `fi
# Disable only the packaged default site. Never alter unrelated sites.
if [ -L /etc/nginx/sites-enabled/default ]; then rm /etc/nginx/sites-enabled/default; fi
ln -sf /etc/nginx/sites-available/td-catch-all /etc/nginx/sites-enabled/td-catch-all
nginx -t
systemctl reload nginx
`);
  if (o.aws) add('AWS CLI', `case "$(dpkg --print-architecture)" in amd64) arch=x86_64;; arm64) arch=aarch64;; *) exit 1;; esac
work=$(mktemp -d)
curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-$arch-${o.awsVersion}.zip" -o "$work/aws.zip"
echo '${o.awsSha256}  '"$work/aws.zip" | sha256sum -c -
unzip -q "$work/aws.zip" -d "$work"
"$work/aws/install" --update
rm -rf "$work"
/usr/local/bin/aws --version
`);
  const preflightStages = o.mongodb ? [{ name: 'MongoDB compatibility', source: `
. /etc/os-release
[ "$ID:$VERSION_ID" = ubuntu:24.04 ] || { echo 'The bundled MongoDB installer requires Ubuntu 24.04.'; exit 1; }
` }] : [];
  return { options: o, preflightStages, stages };
}
module.exports = { serviceOptions, optionalServiceStages, flags };
