'use strict';
// Who pays for this session, as far as the environment tells. The guard's figures are for the
// subscription login; a session billed elsewhere doesn't use it. Values are never shown.
const CLOUD = [['CLAUDE_CODE_USE_BEDROCK', 'Amazon Bedrock'], ['CLAUDE_CODE_USE_VERTEX', 'Google Vertex AI'], ['CLAUDE_CODE_USE_FOUNDRY', 'Microsoft Foundry']];
const OTHER_LOGINS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];

const isOn = (v) => typeof v === 'string' && v !== '' && !/^(0|false|no|off)$/i.test(v);

// The cloud provider this session certainly runs on, or null.
function cloudProvider(env) {
  const hit = CLOUD.find(([name]) => isOn(env[name]));
  return hit ? hit[1] : null;
}

// A variable that may put this session on another account. Claude Code can be told not to use
// it, and a hook can't see that choice, so this only ever warns.
function otherLogin(env) {
  return OTHER_LOGINS.find((name) => typeof env[name] === 'string' && env[name] !== '') || null;
}

module.exports = { cloudProvider, otherLogin };
