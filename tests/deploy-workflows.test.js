'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const WORKFLOWS_DIR = path.join(__dirname, '..', '.github', 'workflows');
const DEPLOY_WORKFLOWS = ['build-and-deploy.yml', 'build-and-deploy-PRODUCTION.yml'];

function readSteps(file) {
  const text = fs.readFileSync(path.join(WORKFLOWS_DIR, file), 'utf8');
  const steps = text.slice(text.indexOf('\n    steps:\n'));
  return steps.split(/\n(?=\s*- [\w-]+:)/).slice(1);
}

function actionOf(step) {
  const match = step.match(/^\s*(?:- )?uses:\s*['"]?([^\s'"#]+)/m);
  return match ? match[1] : null;
}

for (const workflow of DEPLOY_WORKFLOWS) {
  test(`${workflow} pins every action to a full commit SHA`, () => {
    const actions = readSteps(workflow).map(actionOf).filter(Boolean);
    assert.ok(actions.length > 0);
    for (const action of actions) {
      assert.match(action, /^(\.\/.+|[\w.-]+\/[\w./-]+@[0-9a-f]{40})$/, `${action} is not pinned to a commit SHA`);
    }
  });

  test(`${workflow} writes the secrets bundle without a third-party action`, () => {
    const steps = readSteps(workflow);
    assert.ok(steps.some((step) => step.includes('secrets.OTTEHR_SECRETS_JSON')));
    for (const step of steps.filter(actionOf)) {
      assert.ok(!step.includes('secrets.OTTEHR_SECRETS_JSON'), `${actionOf(step)} receives OTTEHR_SECRETS_JSON`);
    }
  });
}
