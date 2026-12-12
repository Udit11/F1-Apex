from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class LLMResult:
    text: str
    model: str


class LLMProvider(Protocol):
    def generate(self, system: str, user: str, **opts: object) -> LLMResult:
        ...
