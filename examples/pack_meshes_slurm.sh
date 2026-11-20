#!/bin/bash
# The 3D Tiles of existing geometry packed into one .3tz archive per structure, on a node next to the files.
#
#   sbatch examples/pack_meshes_slurm.sh GEOMETRY OUT
#
# GEOMETRY is a <report>_meshes folder, OUT where the packed copy goes (never the same folder: the source is left as it is).
# Thousands of small tile files become a few archives, which is what makes the geometry quick to copy off the cluster.
#SBATCH --job-name=pack-meshes
#SBATCH --partition=normal
#SBATCH --cpus-per-task=2
#SBATCH --mem=16G
#SBATCH --time=04:00:00
#SBATCH --output=pack-meshes-%j.log
set -eu

geometry=${1:?usage: sbatch examples/pack_meshes_slurm.sh GEOMETRY OUT}
out=${2:?usage: sbatch examples/pack_meshes_slurm.sh GEOMETRY OUT}

cd "${SLURM_SUBMIT_DIR:-.}"
uv run organella pack "$geometry" -o "$out"
