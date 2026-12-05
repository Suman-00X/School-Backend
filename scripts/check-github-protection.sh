#!/bin/sh
# Is a repository's default branch protected as docs/RELEASE.md requires? (AUD-003)
#
#   sh scripts/check-github-protection.sh <owner>/School-Backend [--branch main]
#   sh scripts/check-github-protection.sh <owner>/School-Frontend [--branch master]
#
# Always checks (any token that can read the repository, e.g. the workflow's GITHUB_TOKEN):
# the branch is protected and requires status checks, including "Dependency audit".
# With an admin token (GH_TOKEN of a repository admin, as in .github/workflows/repo-protection.yml
# when the REPO_ADMIN_TOKEN secret is set) it also checks: force pushes and deletion blocked,
# linear history, administrators included, branch up to date before merging.
# Exit 1 on any gap, with what to fix (sh scripts/setup-github-protection.sh <owner>/<repo>).
set -eu

[ $# -ge 1 ] || { sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
repo=$1
shift
branch=""
[ "${1:-}" = "--branch" ] && branch=$2
case $repo in
  */School-Frontend | */school-frontend) : "${branch:=master}" ;;
  *) : "${branch:=main}" ;;
esac

problems=""
add() { problems="$problems
  - $1"; }

summary=$(gh api "repos/$repo/branches/$branch" --jq '{protected: .protected, contexts: (.protection.required_status_checks.contexts // [])}') || {
  echo "Cannot read $repo branch $branch" >&2
  exit 1
}
echo "$repo $branch: $summary"
printf '%s' "$summary" | grep -q '"protected":true' || add "$branch is not protected"
printf '%s' "$summary" | grep -q '"contexts":\[\]' && add "no required status checks"
printf '%s' "$summary" | grep -q '"Dependency audit"' || add "\"Dependency audit\" is not a required check"

if detail=$(gh api "repos/$repo/branches/$branch/protection" 2>/dev/null); then
  value() { printf '%s' "$detail" | node -e "const d = JSON.parse(require('fs').readFileSync(0, 'utf8')); console.log(String($1))"; }
  [ "$(value 'd.allow_force_pushes?.enabled')" = false ] || add "force pushes are allowed"
  [ "$(value 'd.allow_deletions?.enabled')" = false ] || add "the branch can be deleted"
  [ "$(value 'd.required_linear_history?.enabled')" = true ] || add "linear history is not required"
  [ "$(value 'd.enforce_admins?.enabled')" = true ] || add "administrators are not included"
  [ "$(value 'd.required_status_checks?.strict')" = true ] || add "branches need not be up to date before merging"
else
  echo "(protection details unreadable: the branch is not protected, or this token is not an admin: force-push, deletion and admin settings not checked)"
fi

if [ -n "$problems" ]; then
  echo "Branch protection of $repo $branch is incomplete:$problems"
  echo "Fix: sh scripts/setup-github-protection.sh $repo --branch $branch"
  exit 1
fi
echo "Branch protection of $repo $branch: OK"
