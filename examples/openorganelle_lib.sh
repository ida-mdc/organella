# Shared by the openorganelle_*_slurm.sh scripts and jurkat_slurm.sh: what is measured in each OpenOrganelle volume, and how its
# cells are cut apart. Sourced from the repository root; sets scale, mask_scale and extra (more `organella process` options).

openorganelle_settings() {   # DATASET
    bucket=s3://janelia-cosem-datasets
    case "$1" in
    jrc_hela-2|jrc_hela-3)
        scale=${SCALE:-s2}
        mask_scale=${MASK_SCALE:-s3}
        extra=(--skeletons mito)
        ;;
    jrc_jurkat-1)
        scale=${SCALE:-s3}
        mask_scale=${MASK_SCALE:-s4}
        extra=(--skeletons mito)
        ;;
    jrc_mus-liver-6|jrc_mus-liver-7)
        scale=${SCALE:-s2}
        mask_scale=${MASK_SCALE:-s4}
        extra=()
        ;;
    jrc_ctl-id8-2)
        scale=${SCALE:-s2}
        mask_scale=${MASK_SCALE:-s3}
        extra=()
        ;;
    jrc_choroid-plexus-2)
        scale=${SCALE:-s3}
        mask_scale=${MASK_SCALE:-s4}
        extra=()
        ;;
    *)
        echo "unknown dataset $1 (jrc_hela-2, jrc_hela-3, jrc_jurkat-1, jrc_mus-liver-6, jrc_mus-liver-7, jrc_ctl-id8-2, jrc_choroid-plexus-2)" >&2
        return 2
        ;;
    esac
}

openorganelle_cut() {   # DATASET OUT [CELLS_DIR]: a manifest and a small mask per cell, in CELLS_DIR (default <OUT>/<dataset>/cells)
    local dataset=$1 out=$2 cells_dir=${3:-$2/$1/cells}
    openorganelle_settings "$dataset" || return $?
    case "$dataset" in
    jrc_hela-2|jrc_hela-3)
        # The cells are derived: the membrane and the space around bound a cell, the nucleus seeds it, a watershed cuts
        # touching ones apart. The label arrays are instance maps, except the nucleus' own, which holds one id: it is a mask,
        # a whole structure. The seed size is 2 um3: at the default of 40 the fragments of a neighbouring cell's nucleus are
        # merged into the cell beside it.
        uv run organella cells "$bucket/$dataset/$dataset.n5" "$cells_dir" --prefix "${dataset#jrc_}" \
            --source em/fibsem-uint16 --membrane labels/pm_seg --outside labels/ecs_seg --seed labels/nucleus_seg \
            --scale "$scale" --mask-scale "$mask_scale" --min-seed-um3 2 \
            --entity mito=labels/mito_seg --entity mito-mem=labels/mito-mem_seg --entity er=labels/er_seg \
            --entity golgi=labels/golgi_seg --entity lyso=labels/lyso_seg --entity ld=labels/ld_seg \
            --entity endo=labels/endo_seg --entity vesicle=labels/vesicle_seg --entity nucleus=labels/nucleus_seg \
            --instances mito,mito-mem,er,golgi,lyso,ld,endo,vesicle --masks nucleus
        ;;
    jrc_jurkat-1)
        # Derived like HeLa. Its nucleus is an instance array here, and the seed size is the default.
        uv run organella cells "$bucket/$dataset/$dataset.n5" "$cells_dir" --prefix jurkat --source em/fibsem-uint16 \
            --membrane labels/pm_seg --outside labels/ecs_seg --seed labels/nucleus_seg \
            --scale "$scale" --mask-scale "$mask_scale" \
            --entity mito=labels/mito_seg --entity mito-mem=labels/mito-mem_seg \
            --entity er=labels/er_seg --entity golgi=labels/golgi_seg --entity lyso=labels/lyso_seg \
            --entity ld=labels/ld_seg --entity endo=labels/endo_seg --entity nucleus=labels/nucleus_seg \
            --instances mito,mito-mem,er,golgi,lyso,ld,endo,nucleus
        ;;
    jrc_mus-liver-6|jrc_mus-liver-7)
        # The volume ships a segmentation of its cells, so they are cut from that, not derived. Its structure arrays are
        # binary, so liver_cells.py declares every structure a mask.
        uv run python examples/liver_cells.py "$dataset" "$cells_dir" \
            --scale "$scale" --mask-scale "$mask_scale" --min-um3 "${MIN_UM3:-100}"
        ;;
    jrc_ctl-id8-2)
        # A killer T cell on an ovarian cancer cell. The volume ships a cell array (ids 1-5); the structures are binary masks.
        uv run python examples/liver_cells.py "$dataset" "$cells_dir" --seg-root recon-1/labels/inference \
            --cell-array cell_seg --prefix ctl-id8-2 --entities mito_seg,er_seg,golgi_seg,lyso_seg,cent_seg,nucleus_seg \
            --scale "$scale" --mask-scale "$mask_scale" --min-um3 "${MIN_UM3:-50}"
        ;;
    jrc_choroid-plexus-2)
        # The cells are derived from the plasma membrane, seeded by the nuclei, as for HeLa (there is no extracellular-space array).
        # The labels are written at twice the EM's resolution here (their s0 is 4 nm, the EM's 8), so a level name does not mean the same
        # size in both and the label array stands in as the image.
        uv run organella cells "$bucket/$dataset/$dataset.zarr" "$cells_dir" --prefix choroid-plexus-2 \
            --source recon-1/labels/inference/pm_seg --membrane recon-1/labels/inference/pm_seg --seed recon-1/labels/inference/nucleus_seg \
            --scale "$scale" --mask-scale "$mask_scale" --min-seed-um3 2 \
            --entity mito=recon-1/labels/inference/mito_seg --entity er=recon-1/labels/inference/er_seg \
            --entity endo=recon-1/labels/inference/endo_seg --entity vesicle=recon-1/labels/inference/vesicle_seg \
            --entity nucleus=recon-1/labels/inference/nucleus_seg \
            --instances mito,er,endo,vesicle --masks nucleus
        ;;
    esac
}
