#!/bin/bash
# The ovules, one array task each, then a merge. Each task writes <OUT>/reports/<ovule>.parquet. The geometry goes to
# <OUT>_meshes, and the merge writes the joined report <OUT>.parquet.
#
#   sh examples/ovule_process_slurm.sh DATA/ovule_input OUT       # submits the array and the merge
#
# DATA/ovule_input is what examples/ovule_example.py wrote (a folder per ovule). Each task measures one ovule. Its
# cells and nuclei are the structures and the ovule's mask is the object, so the report holds the distance from every
# nucleus to the cells around it.
#
# STEP       submit (default)  submit the array and the merge
#            task              measure one ovule (the array's own step)
#            merge             join the reports
set -eu
step=${STEP:-submit}
input=${1:?usage: sh examples/ovule_process_slurm.sh DATA/ovule_input OUT}
out=${2:?usage: sh examples/ovule_process_slurm.sh DATA/ovule_input OUT}

case "$step" in
submit)
    n=$(ls "$input" | wc -l)
    uv sync --quiet; export UV_NO_SYNC=1
    array=$(STEP=task sbatch --parsable --job-name=ovule --array=1-"$n" --cpus-per-task=16 --mem="${MEM:-240G}" --time="${TIME:-1-00:00:00}" \
        --output=ovule-%A_%a.log --export=ALL --partition=normal "$0" "$input" "$out")
    merge=$(STEP=merge sbatch --parsable --dependency=afterany:"$array" --job-name=ovule-merge --cpus-per-task=4 --mem=64G --time=02:00:00 \
        --output=ovule-merge-%j.log --export=ALL --partition=normal "$0" "$input" "$out")
    echo "ovules: tasks $array, merge $merge"
    ;;
task)
    cd "${SLURM_SUBMIT_DIR:-.}"
    name=$(ls "$input" | sed -n "${SLURM_ARRAY_TASK_ID:?this step is a task of a job array}p")
    [ -n "$name" ] || exit 0
    stage="$out/stage/$name"; mkdir -p "$stage" "$out/reports"
    ln -sfn "$(cd "$input/$name" && pwd)" "$stage/$name"
    uv run organella process "$stage" -o "$out/reports/$name.parquet" --mesh-dir "${out}_meshes" --threads "${SLURM_CPUS_PER_TASK:-16}" \
        --object-mask ovule --object-noun ovule --with-mesh --multires-min-vertices 1000 --voxel-size-um 0.28,0.127,0.127
    ;;
merge)
    cd "${SLURM_SUBMIT_DIR:-.}"
    uv run organella merge "$out/reports"/*.parquet -o "$out.parquet"
    ;;
*)
    echo "STEP must be submit, task or merge, not '$step'" >&2; exit 2 ;;
esac
