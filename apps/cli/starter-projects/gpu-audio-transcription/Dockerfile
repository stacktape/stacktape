FROM public.ecr.aws/docker/library/python:3.13-slim

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# The NVIDIA libraries come from pip. This tells the system where they are.
ENV LD_LIBRARY_PATH=/usr/local/lib/python3.13/site-packages/nvidia/cublas/lib:/usr/local/lib/python3.13/site-packages/nvidia/cudnn/lib

# Keeps the model in the image, so a job does not download it every time.
ARG WHISPER_MODEL=large-v3-turbo
ENV WHISPER_MODEL=$WHISPER_MODEL
RUN python -c "from faster_whisper import download_model; import os; download_model(os.environ['WHISPER_MODEL'])"

COPY transcribe.py ./
CMD ["python", "transcribe.py"]
