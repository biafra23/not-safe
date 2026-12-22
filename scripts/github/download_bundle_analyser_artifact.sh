# We use this instead of action-download-artifact. See discussion on
# https://github.com/dawidd6/action-download-artifact/issues/240
set -xe
# The repository the workflow runs in, so that forks compare with their own base branch
REPOSITORY="${GITHUB_REPOSITORY:-eternalsafe/wallet}"
WORKFLOW="nextjs-bundle-analysis.yml"
ARTIFACT_NAME="bundle"
DESTINATION=".next/analyze/base"
BASE_BRANCH="eternalsafe"

RUN_ID=$(
  gh api \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    "/repos/${REPOSITORY}/actions/workflows/${WORKFLOW}/runs?event=push&branch=${BASE_BRANCH}&status=success&per_page=1" \
    --jq ".workflow_runs[0].id // empty"
)

DOWNLOAD_URL=""
if [ -n "$RUN_ID" ]; then
  DOWNLOAD_URL=$(
    gh api \
      -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      "/repos/${REPOSITORY}/actions/runs/${RUN_ID}/artifacts?name=${ARTIFACT_NAME}" \
      --jq '[.artifacts[] | select(.expired | not)][0].archive_download_url // empty'
  )
fi

# No run yet, or its artifact has expired. The workflow skips the comparison without the directory
if [ -z "$DOWNLOAD_URL" ]; then
  echo "::notice::Bundle size not compared: no ${ARTIFACT_NAME} artifact of ${BASE_BRANCH} in ${REPOSITORY}."
  exit 0
fi

set +x
curl --fail -H "Accept: application/vnd.github+json" -H "Authorization: token $GH_TOKEN" -L -o "${DESTINATION}.zip" "$DOWNLOAD_URL"
set -x
unzip "${DESTINATION}.zip" -d "${DESTINATION}"
mkdir -p "${DESTINATION}/bundle"
mv "${DESTINATION}/__bundle_analysis.json" "${DESTINATION}/bundle/"
rm "${DESTINATION}.zip"
