module.exports = {
  apps: [{
    name: 'dovi-v2',
    script: 'server/index.js',
    cwd: __dirname + '/..',
    node_args: '--disable-warning=ExperimentalWarning',
    env: { NODE_ENV: 'production', PORT: 3226, HOST: '127.0.0.1', DOVI_ENV: 'production' },
    max_restarts: 10,
    min_uptime: '20s',
    exp_backoff_restart_delay: 200,
    out_file: 'logs/out.log',
    error_file: 'logs/err.log',
    merge_logs: true,
    time: true,
  }],
};
