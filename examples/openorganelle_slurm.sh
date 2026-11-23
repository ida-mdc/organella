#!/bin/bash
# One OpenOrganelle volume, every cell in it, measured with contacts, skeletons (HeLa) and 3D geometry: the HeLa cells of
# Heinrich et al. (Nature 2021), the mouse-liver volumes of Parlakgül, Arruda et al. (Nature 2022), a killer T cell on an
# ovarian cancer cell (ctl-id8-2) and the choroid plexus (choroid-plexus-2).
#
#   sbatch examples/openorganelle_slurm.sh DATASET OUT
#   sh examples/openorganelle_submit_all.sh OUT           all six, side by side
#
# DATASET is jrc_hela-2, jrc_hela-3, jrc_mus-liver-6, jrc_mus-liver-7, jrc_ctl-id8-2 or jrc_choroid-plexus-2.
# Run from the repository root. OUT gets:
#   <OUT>/<dataset>/cells        a manifest and a small mask per cell
#   <OUT>/<dataset>.parquet      the report
#   <OUT>/<dataset>_meshes       its geometry
# Nothing is downloaded: the job reads the cells from S3. A job that is killed and submitted again carries on where
# it stopped (--resume), so a time limit costs only the cell it was in.
#
# SCALE       the scale every cell is measured at. Default s2, except s3 for choroid-plexus-2. At s2 a voxel is 16 nm
#             laterally and 21 nm in z for HeLa, and 32 nm for liver. The papers measured at 4 and 8 nm (s0 and s1).
#             A finer scale takes more of everything, see below.
# MASK_SCALE  a coarser scale that the cells are cut apart at, read whole. Default s3 for HeLa and ctl-id8-2, s4 for
#             liver and choroid plexus.
# MIN_UM3     for liver and ctl-id8-2: cells smaller than this are slivers of cells that the volume cuts off.
#             Default 100, and 50 for ctl-id8-2.
# REACH_UM    how far distances are exact (default 1). The reach must fit in CHUNK_EDGE voxels. 1 um is 63 voxels at
#             HeLa s2 and 31 at liver s2. At HeLa s1 it is 125 voxels and needs CHUNK_EDGE=192. At s0 use REACH_UM=0.5.
# THREADS, CACHE_GB, CHUNK_EDGE   --threads, --cache-gb and --chunk-edge (defaults 16, 4 and 128).
#
# This runs every cell of the volume one after another in one job. To run the cells side by side, one job each, see
# openorganelle_submit_cells.sh.
#
# Resources.
# - The liver arrays are all masks, so a liver cell has no instances. Its rows are the structures' volumes, surfaces
#   and depths, and the voxels are what cost.
# - A HeLa cell has thousands of instances, each measured in its own box. The instances are what take the time.
# The time and memory below are what the Jurkat cells needed at a comparable number of voxels (58 GB and 16 minutes
# for 1.4 G voxels at s1). They were not measured on these volumes. Look at the first job's seff and adjust.
#SBATCH --job-name=openorganelle
#SBATCH --partition=normal
#SBATCH --cpus-per-task=16
#SBATCH --mem=160G
#SBATCH --time=3-00:00:00
#SBATCH --output=openorganelle-%j.log
set -eu

dataset=${1:?usage: sbatch examples/openorganelle_slurm.sh DATASET OUT}
out=${2:?usage: sbatch examples/openorganelle_slurm.sh DATASET OUT}
threads=${THREADS:-${SLURM_CPUS_PER_TASK:-4}}
cache_gb=${CACHE_GB:-4}
chunk_edge=${CHUNK_EDGE:-128}
reach=${REACH_UM:-1}

cd "${SLURM_SUBMIT_DIR:-.}"
mkdir -p "$out/$dataset"
. examples/openorganelle_lib.sh
openorganelle_cut "$dataset" "$out"

uv run organella process "$out/$dataset/cells" -o "$out/$dataset.parquet" --object-noun cell --with-mesh ${extra[@]+"${extra[@]}"} \
    --reach-um "$reach" --resume --threads "$threads" --cache-gb "$cache_gb" --chunk-edge "$chunk_edge"
echo "report: $out/$dataset.parquet"
