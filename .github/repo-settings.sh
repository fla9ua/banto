#!/bin/sh
# Applies this repository's GitHub settings. Safe to run again. It never changes the visibility.
# Usage: .github/repo-settings.sh [OWNER/REPO]   (needs gh, logged in as an admin of the repository)
set -eu
repo=${1:-fla9ua/banto}
api() { gh api --silent "$@"; }

api -X PATCH "repos/$repo" \
  -f description='Claude Code plugin: Claude acts as product manager, runs parallel subagents from a GitHub Issue dependency graph, and shows progress on a local dashboard.' \
  -F has_issues=true -F has_wiki=false -F has_projects=false \
  -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false \
  -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=COMMIT_MESSAGES \
  -F delete_branch_on_merge=true

api -X PUT "repos/$repo/topics" \
  -f 'names[]=claude-code' -f 'names[]=claude-code-plugin' -f 'names[]=ai-agents' \
  -f 'names[]=subagents' -f 'names[]=github-issues' -f 'names[]=project-management' \
  -f 'names[]=dashboard' -f 'names[]=developer-tools'

# Only actions made by GitHub, pinned to a commit, with a read-only token.
api -X PUT "repos/$repo/actions/permissions" -F enabled=true -f allowed_actions=selected -F sha_pinning_required=true
api -X PUT "repos/$repo/actions/permissions/selected-actions" -F github_owned_allowed=true -F verified_allowed=false
api -X PUT "repos/$repo/actions/permissions/workflow" -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false

api -X PUT "repos/$repo/vulnerability-alerts"

if [ "$(gh api "repos/$repo" --jq .private)" = true ]; then
  echo "Applied. Skipped until $repo is public: rules for main, private vulnerability reports, secret scanning."
  exit
fi

api -X PUT "repos/$repo/private-vulnerability-reporting"
api -X PATCH "repos/$repo" --input - <<'JSON'
{"security_and_analysis":{"secret_scanning":{"status":"enabled"},"secret_scanning_push_protection":{"status":"enabled"}}}
JSON

# Changes to main go through a pull request that passed CI. No approval is needed, so a sole maintainer can merge.
id=$(gh api "repos/$repo/rulesets" --jq '.[] | select(.name == "main") | .id')
if [ -n "$id" ]; then set -- -X PUT "repos/$repo/rulesets/$id"; else set -- -X POST "repos/$repo/rulesets"; fi
api "$@" --input - <<'JSON'
{
  "name": "main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "pull_request", "parameters": {
      "required_approving_review_count": 0,
      "dismiss_stale_reviews_on_push": false,
      "require_code_owner_review": false,
      "require_last_push_approval": false,
      "required_review_thread_resolution": false,
      "allowed_merge_methods": ["squash"]
    } },
    { "type": "required_status_checks", "parameters": {
      "strict_required_status_checks_policy": false,
      "required_status_checks": [
        { "context": "check (ubuntu-latest, 22.18.0)" },
        { "context": "check (ubuntu-latest, 24)" },
        { "context": "check (windows-latest, 24)" }
      ]
    } }
  ]
}
JSON
echo "Applied, including the settings for a public repository."
