$ErrorActionPreference = "Stop"
$R = "E:\AI-Workspace\zaude-voice"
New-Item -ItemType Directory -Force $R, "$R\models", "$R\refs", "$R\out" | Out-Null
Set-Location $R
$env:UV_HTTP_TIMEOUT = "600"
$uv = "$env:USERPROFILE\AppData\Local\hermes\bin\uv.exe"
if (-not (Test-Path "$R\.venv\Scripts\python.exe")) { & $uv venv --python 3.12 .venv }
& $uv pip install --python .venv\Scripts\python.exe torch torchaudio --index-url https://download.pytorch.org/whl/cu128
& $uv pip install --python .venv\Scripts\python.exe qwen-tts soundfile numpy scipy librosa praat-parselmouth pyyaml "huggingface_hub[cli]" hf_transfer faster-whisper fastapi "uvicorn[standard]" python-multipart
$env:HF_HUB_ENABLE_HF_TRANSFER = "1"
& .venv\Scripts\hf.exe download Qwen/Qwen3-TTS-12Hz-1.7B-Base --local-dir models\Base-1.7B
& .venv\Scripts\hf.exe download Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice --local-dir models\CustomVoice-1.7B
& .venv\Scripts\hf.exe download Systran/faster-whisper-small --local-dir models\whisper-small
& .venv\Scripts\python.exe -c "import torch, qwen_tts; print('CUDA', torch.cuda.is_available(), torch.cuda.get_device_name(0))"
"INSTALL_DONE" | Out-File "$R\install.done"
