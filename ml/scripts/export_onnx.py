"""Export the two encoders to ONNX, quantise to int8, and lay them out for transformers.js.

  minilm    base all-MiniLM-L6-v2 (zero-shot necessity C1; policy check C3-C4)   feature-extraction
  category  SetFit-tuned MiniLM body (necessity, configs C2-C4)                  feature-extraction

The policy check needs no third encoder: its logistic-regression head (policy-head.json, from
train_policy_head.py) runs on base MiniLM embeddings. A fine-tuned classifier can still be
exported with the "policy" name (text-classification) for experiments; it is not shipped.

Layout written to extension/models/<name>/:
  config.json, tokenizer.json, tokenizer_config.json, special_tokens_map.json, vocab.txt
  onnx/model_quantized.onnx   (int8 dynamic quantisation; transformers.js dtype 'q8')
and extension/models/SHA256SUMS with a hash for every bundled model file (supply-chain check).

Usage: python ml/scripts/export_onnx.py [minilm category]
"""
import hashlib
import shutil
import sys
import tempfile
from pathlib import Path

import torch
from onnxruntime.quantization import QuantType, quantize_dynamic
from transformers import AutoModel, AutoModelForSequenceClassification, AutoTokenizer

ROOT = Path(__file__).resolve().parents[2]
EXT = ROOT / "extension" / "models"
SOURCES = {
    "minilm": ("sentence-transformers/all-MiniLM-L6-v2", "feature-extraction"),
    "category": (str(ROOT / "ml" / "models" / "category-setfit"), "feature-extraction"),
    "policy": (str(ROOT / "ml" / "models" / "policy"), "text-classification"),
}
DEFAULT = ["minilm", "category"]
MAX_LENGTH = 256   # sentence-transformers truncates MiniLM input at 256 tokens; match it in the browser
TOKENIZER_FILES = ["tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "vocab.txt"]


class Encoder(torch.nn.Module):
    """Exposes last_hidden_state (feature-extraction) or logits (classification)."""
    def __init__(self, model, task):
        super().__init__(); self.model = model; self.task = task
    def forward(self, input_ids, attention_mask, token_type_ids):
        out = self.model(input_ids=input_ids, attention_mask=attention_mask, token_type_ids=token_type_ids)
        return out.logits if self.task == "text-classification" else out.last_hidden_state


def export_fp32(src, task, onnx_path):
    model = (AutoModelForSequenceClassification if task == "text-classification" else AutoModel).from_pretrained(src)
    model.eval()
    tok = AutoTokenizer.from_pretrained(src)
    dummy = tok(["a short example sentence", "another one"], padding=True, return_tensors="pt")
    out_name = "logits" if task == "text-classification" else "last_hidden_state"
    axes = {"input_ids": {0: "batch", 1: "seq"}, "attention_mask": {0: "batch", 1: "seq"}, "token_type_ids": {0: "batch", 1: "seq"},
            out_name: {0: "batch"} if task == "text-classification" else {0: "batch", 1: "seq"}}
    torch.onnx.export(Encoder(model, task), (dummy["input_ids"], dummy["attention_mask"], dummy["token_type_ids"]),
                      str(onnx_path), input_names=["input_ids", "attention_mask", "token_type_ids"],
                      output_names=[out_name], dynamic_axes=axes, opset_version=17, dynamo=False)
    return model, tok


def export(name):
    src, task = SOURCES[name]
    dest = EXT / name
    if dest.exists(): shutil.rmtree(dest)
    (dest / "onnx").mkdir(parents=True)
    with tempfile.TemporaryDirectory() as tmp:
        fp32 = Path(tmp) / "model.onnx"
        model, tok = export_fp32(src, task, fp32)
        quantize_dynamic(str(fp32), str(dest / "onnx" / "model_quantized.onnx"), weight_type=QuantType.QInt8)
    model.config.save_pretrained(str(dest))
    tok.model_max_length = MAX_LENGTH
    tok.save_pretrained(str(dest))
    for f in dest.iterdir():                     # keep only what transformers.js needs
        if f.is_file() and f.name not in TOKENIZER_FILES + ["config.json"]: f.unlink()
    size = (dest / "onnx" / "model_quantized.onnx").stat().st_size / 1e6
    print(f"{name}: {task}, int8 model {size:.1f} MB -> {dest}")


def write_hashes():
    lines = []
    for f in sorted(EXT.rglob("*")):
        if f.is_file() and f.name != "SHA256SUMS":
            lines.append(f"{hashlib.sha256(f.read_bytes()).hexdigest()}  {f.relative_to(EXT).as_posix()}")
    (EXT / "SHA256SUMS").write_text("\n".join(lines) + "\n", newline="\n")  # LF so `sha256sum -c` works everywhere
    print(f"wrote {len(lines)} hashes to {EXT / 'SHA256SUMS'}")


if __name__ == "__main__":
    for n in (sys.argv[1:] or DEFAULT):
        export(n)
    write_hashes()
