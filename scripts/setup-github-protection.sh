#!/bin/sh
# Protect a repository's default branch on GitHub (AUD-003, docs/RELEASE.md › Branch protection).
# Run by the repository owner AFTER the first push (the required checks then exist), with a
# `gh` that is signed in as an admin of the repository. Idempotent: run it again after
# changing the CI job names.
#
#   sh scripts/setup-github-protection.sh <owner>/School-Backend              # main, backend checks
#   sh scripts/setup-github-protection.sh <owner>/School-Frontend             # master, frontend checks
#   options: --branch <name>  --checks "Check A;Check B"  --require-review  --dry-run
#
# What it sets on the branch:
#   - required status checks (the CI jobs below), branch must be up to date before merging
#   - pull request before merging; with --require-review one approving review (use it once
#     there is a second maintainer: GitHub does not let authors approve their own PR)
#   - linear history, conversation resolution, no force pushes, no deletion
#   - applies to administrators too
# And on the repository: Dependabot alerts and security updates. Secret scanning and push
# protection are already on (public repositories).
# Check the result any time: sh scripts/check-github-protection.sh <owner>/<repo>
set -eu

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

[ $# -ge 1 ] || usage
repo=$1
shift
branch=""
checks=""
review=false
dry=false
while [ $# -gt 0 ]; do
  case $1 in
    --branch) branch=$2; shift 2 ;;
    --checks) checks=$2; shift 2 ;;
    --require-review) review=true; shift ;;
    --dry-run) dry=true; shift ;;
    *) usage ;;
  esac
done

case $repo in
  */School-Frontend | */school-frontend)
    : "${branch:=master}"
    : "${checks:=Typecheck, lint and build;Dependency audit;Web image}"
    ;;
  */School-Backend | */school-backend)
    : "${branch:=main}"
    # The names GitHub shows for the jobs of .github/workflows/ci.yml (matrix legs included)
    : "${checks:=Static checks;Lint and test (Node 22);Lint and test (Node 24);Lint and test (Node 24, API as least-privilege role);Dependency audit;Backup and restore drill;Docker images;Compose files}"
    ;;
  *)
    [ -n "$branch" ] && [ -n "$checks" ] || { echo "Unknown repository: give --branch and --checks" >&2; exit 1; }
    ;;
esac

# "A;B" -> [{"context":"A"},{"context":"B"}] (job names contain commas, so ";" separates them)
checks_json=$(printf '%s' "$checks" | node -e '
  const names = require("fs").readFileSync(0, "utf8").split(";").map(name => name.trim()).filter(Boolean);
  console.log(JSON.stringify(names.map(context => ({ context }))));')

if $review; then
  reviews='{"required_approving_review_count":1,"dismiss_stale_reviews":true,"require_code_owner_reviews":false}'
else
  reviews='{"required_approving_review_count":0,"dismiss_stale_reviews":true,"require_code_owner_reviews":false}'
fi

body=$(cat <<JSON
{
  "required_status_checks": { "strict": true, "checks": $checks_json },
  "enforce_admins": true,
  "required_pull_request_reviews": $reviews,
  "restrictions": null,
  "required_linear_history": true,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true
}
JSON
)

echo "Protecting $repo branch $branch with required checks:"
printf '%s\n' "$checks_json" | node -e 'for (const c of JSON.parse(require("fs").readFileSync(0, "utf8"))) console.log("  - " + c.context)'
if $dry; then
  echo "--dry-run: would PUT repos/$repo/branches/$branch/protection with:"
  echo "$body"
  exit 0
fi

gh api --silent "repos/$repo/branches/$branch" >/dev/null || { echo "Branch $branch not found in $repo: push it first" >&2; exit 1; }
printf '%s' "$body" | gh api --silent -X PUT "repos/$repo/branches/$branch/protection" -H "Accept: application/vnd.github+json" --input -
gh api --silent -X PUT "repos/$repo/vulnerability-alerts" || echo "Could not enable Dependabot alerts (needs admin)" >&2
gh api --silent -X PUT "repos/$repo/automated-security-fixes" || echo "Could not enable Dependabot security updates" >&2
echo "Done. Verify: sh scripts/check-github-protection.sh $repo --branch $branch"
