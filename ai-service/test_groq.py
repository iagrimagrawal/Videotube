
import os
from dotenv import load_dotenv
from openai import OpenAI

load_dotenv()

api_key = os.getenv("GROQ_API_KEY")
base_url = os.getenv("GROQ_BASE_URL")
model = os.getenv("GROQ_MODEL")

if not api_key:
    raise ValueError("GROQ_API_KEY is missing from .env")

client = OpenAI(
    api_key=api_key,
    base_url=base_url,
    timeout=60
)

print("Checking Groq API connection...")

# Check available models
models = client.models.list()
available_models = [item.id for item in models.data]

print("API connection successful!")
print("Configured model:", model)
print("Model available:", model in available_models)

if model not in available_models:
    print("Please select an available model.")
    print("Available models:", available_models)
    raise SystemExit(1)

# Test actual AI generation
response = client.chat.completions.create(
    model=model,
    messages=[
        {
            "role": "system",
            "content": "You are a helpful video summarization assistant."
        },
        {
            "role": "user",
            "content": "Summarize this sentence in one line: VideoTube is a video sharing platform where users can upload, watch and interact with videos."
        }
    ],
    max_completion_tokens=150
)

print("\nAI RESPONSE:")
print(response.choices[0].message.content)

print("\nGroq API test completed successfully!")
