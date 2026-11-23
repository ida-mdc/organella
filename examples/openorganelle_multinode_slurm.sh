#!/bin/bash
# One big cell of an OpenOrganelle volume on several nodes of one allocation. This script starts a dask scheduler here
# and a dask worker on every node. `organella process --scheduler` then sends the cell's chunks to the workers.
# openorganelle_submit_cells.sh submits it, with NODES and CELLS set, after the volume has been cut.
#
#   sbatch --nodes=N --ntasks-per-node=1 examples/openorganelle_multinode_slurm.sh DATASET OUT      with CELLS=<cell>
#
# The report and geometry go where the `cell` step of openorganelle_cells_slurm.sh puts them
# (<OUT>/<dataset>/reports/<cell>.parquet and <OUT>/<dataset>_meshes), so its merge step joins them.
# The measuring settings (SCALE, MASK_SCALE, REACH_UM, CACHE_GB, CHUNK_EDGE) are those of openorganelle_slurm.sh.
# WORKERS_PER_NODE (default 2) splits a node's cores and memory between that many worker processes.
# MESH_WORKERS (default 4) is the number of processes that simplify meshes here.
#SBATCH --partition=normal
set -eu

dataset=${1:?usage: CELLS=<cell> sbatch examples/openorganelle_multinode_slurm.sh DATASET OUT}
out=${2:?usage: CELLS=<cell> sbatch examples/openorganelle_multinode_slurm.sh DATASET OUT}
cache_gb=${CACHE_GB:-4}
chunk_edge=${CHUNK_EDGE:-128}
reach=${REACH_UM:-1}

cd "${SLURM_SUBMIT_DIR:-.}"
. examples/openorganelle_lib.sh
cells="$out/$dataset/cells"
reports="$out/$dataset/reports"

name=${CELLS:?CELLS names the cell to run, e.g. CELLS=hela-2_01}
openorganelle_settings "$dataset"
mkdir -p "$reports"
host=${SCHEDULER_HOST:-$(hostname -f)}
port=${SCHEDULER_PORT:-8786}
nodes=${SLURM_NNODES:-1}
per_node=${WORKERS_PER_NODE:-2}
cpus=${SLURM_CPUS_PER_TASK:-16}
memory=auto
# Each worker may use 90% of its share of the node's memory, so that the node itself does not run out first.
[ -n "${SLURM_MEM_PER_NODE:-}" ] && memory="$(( SLURM_MEM_PER_NODE * 9 / 10 / per_node ))MB"
workers_pid=""; scheduler_pid=""
trap 'kill $workers_pid $scheduler_pid 2>/dev/null || true' EXIT
uv run dask scheduler --port "$port" --no-dashboard > "scheduler-${SLURM_JOB_ID:-local}.log" 2>&1 &
scheduler_pid=$!
for _ in $(seq 60); do (echo > "/dev/tcp/$host/$port") 2>/dev/null && break; sleep 2; done
srun --ntasks="$nodes" --ntasks-per-node=1 uv run dask worker "tcp://$host:$port" --nworkers "$per_node" \
    --nthreads "$(( cpus / per_node ))" --memory-limit "$memory" --no-dashboard > "workers-${SLURM_JOB_ID:-local}.log" 2>&1 &
workers_pid=$!
uv run python -c "from distributed import Client; Client('tcp://$host:$port').wait_for_workers($(( nodes * per_node )), timeout=300)"
uv run organella process "$cells/$name/source.json" -o "$reports/$name.parquet" --mesh-dir "$out/${dataset}_meshes" \
    --object-noun cell --with-mesh ${extra[@]+"${extra[@]}"} --reach-um "$reach" --resume --scheduler "tcp://$host:$port" \
    --mesh-workers "${MESH_WORKERS:-4}" --cache-gb "$cache_gb" --chunk-edge "$chunk_edge"
echo "report: $reports/$name.parquet"
