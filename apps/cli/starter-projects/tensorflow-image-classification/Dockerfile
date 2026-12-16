FROM tensorflow/tensorflow:2.21.0

COPY requirements.txt requirements.txt

RUN pip install --no-cache-dir -r requirements.txt

WORKDIR /app/

ADD src/classify-images.py classify-images.py
ADD src/labels.txt labels.txt

CMD python classify-images.py
