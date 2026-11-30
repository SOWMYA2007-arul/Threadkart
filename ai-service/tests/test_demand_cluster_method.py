"""query_clusters.method is VARCHAR(40): the stored grouping label must always fit (no database needed)."""

import pytest

from core.config import Settings
from demand_intelligence.grouping import CharNgramEmbedder
from demand_intelligence.job import CLUSTER_METHOD_MAX, cluster_method


@pytest.mark.parametrize("label", ["hybrid/lexicon", f"hybrid/{CharNgramEmbedder.name}", "x" * CLUSTER_METHOD_MAX])
def test_short_labels_are_stored_unchanged(label):
    assert cluster_method(label) == label


def test_the_default_text_model_label_is_shortened():
    # The label the old service failed on: 44 characters.
    assert cluster_method("hybrid/paraphrase-multilingual-minilm-l12-v2") == "hybrid/semantic"


def test_the_configured_default_model_fits():
    # Built the same way as DemandJob.method: "hybrid/" + the embedder's name (lower-cased last path part).
    model = Settings.model_fields["text_embed_model"].default
    label = f"hybrid/{model.rsplit('/', 1)[-1].lower()}"
    assert len(label) > CLUSTER_METHOD_MAX  # documents why the fix is needed
    assert len(cluster_method(label)) <= CLUSTER_METHOD_MAX


@pytest.mark.parametrize("label", ["a" * 41, "b" * 200, "averyveryveryverylongprefixwithoutslash/" + "c" * 10])
def test_any_label_fits(label):
    assert len(cluster_method(label)) <= CLUSTER_METHOD_MAX
