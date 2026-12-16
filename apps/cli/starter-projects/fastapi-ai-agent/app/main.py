from fastapi import FastAPI
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from app.agent import agent
from app.conversations import load_conversation, save_conversation

app = FastAPI(title="AI agent")


class Question(BaseModel):
    conversation_id: str = Field(min_length=1, max_length=100)
    message: str = Field(min_length=1, max_length=10_000)


class Answer(BaseModel):
    answer: str


@app.get("/")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/chat")
async def chat(question: Question) -> Answer:
    history = await run_in_threadpool(load_conversation, question.conversation_id)
    result = await agent.run(question.message, message_history=history)
    await run_in_threadpool(
        save_conversation, question.conversation_id, result.all_messages()
    )
    return Answer(answer=result.output)
