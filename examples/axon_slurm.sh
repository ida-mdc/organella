#!/bin/bash
# The corpus callosum micrographs of DANDI 001436, downloaded, cut into one folder each and measured:
#   sbatch examples/axon_slurm.sh ../data ../data/axon
#SBATCH --job-name=axon
#SBATCH --partition=normal
#SBATCH --cpus-per-task=16
#SBATCH --mem=128G
#SBATCH --time=24:00:00
#SBATCH --output=axon-%j.log
set -eu
data=${1:?usage: sbatch examples/axon_slurm.sh DATA OUT}
out=${2:?usage: sbatch examples/axon_slurm.sh DATA OUT}
uv run examples/axon_example.py "$data"
uv run organella process "$data/axon_input" -p callosum -o "$out.parquet" --mesh-dir "${out}_meshes" --threads "${SLURM_CPUS_PER_TASK:-4}" \
    --object-mask field --object-noun micrograph --with-mesh --voxel-size-um 0.00236,0.00236 --reach-um 0.5 --chunk-edge 256
