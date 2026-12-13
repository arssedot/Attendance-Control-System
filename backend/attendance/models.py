from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator

Role = Literal["ROLE_TEACHER", "ROLE_STUDENT"]
SessionState = Literal["ACTIVE", "EXPIRED", "CLOSED"]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Login(Input):
    login: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=256)
    client: Literal["web"] = "web"
    remember: bool = True


class User(BaseModel):
    id: UUID
    login: str
    display_name: str
    role: Role


class Tokens(BaseModel):
    user: User
    access_token: str
    expires_in: int


class SessionCreate(Input):
    schedule_id: UUID
    ttl_minutes: int = Field(10, ge=1, le=120)
    late_after_minutes: int = Field(5, ge=0, le=30)
    open_now: bool = False


class SessionPatch(Input):
    ttl_minutes: int | None = Field(None, ge=1, le=120)
    late_after_minutes: int | None = Field(None, ge=0, le=30)
    close: Literal[True] | None = None
    renew: bool = False

    @model_validator(mode="after")
    def validate_action(self):
        has_settings = self.ttl_minutes is not None or self.late_after_minutes is not None
        if bool(self.close) == has_settings or (self.renew and self.ttl_minutes is None):
            raise ValueError("Укажите срок или границу опоздания либо закройте сессию.")
        return self


class SessionView(BaseModel):
    id: UUID
    schedule_id: UUID
    state: SessionState
    issued_at: datetime
    expires_at: datetime
    late_at: datetime
    closed_at: datetime | None
    qr_image: str | None
    check_in_url: str | None = None
    server_time: datetime


class Lesson(BaseModel):
    id: UUID
    subject: str
    subject_en: str | None = None
    group_name: str
    teacher_name: str
    building_name: str
    building_name_en: str | None = None
    room: str
    room_en: str | None = None
    starts_at: datetime
    ends_at: datetime
    session_id: UUID | None
    session_state: SessionState | None
    marked: bool
    source: Literal["LOCAL", "UNN"]
    geozone_configured: bool
    max_accuracy_m: int | None = None
    group_id: UUID | None
    building_id: UUID | None
    teacher_managed: bool


LessonText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=250)]


class LessonWrite(Input):
    subject: LessonText
    room: LessonText
    group_id: UUID | None
    building_id: UUID | None
    starts_at: AwareDatetime
    ends_at: AwareDatetime

    @model_validator(mode="after")
    def validate_times(self):
        if not (1970 <= self.starts_at.year <= 9998 and self.ends_at > self.starts_at):
            raise ValueError("Укажите допустимое время начала и окончания занятия.")
        return self


class ScheduleOption(BaseModel):
    id: UUID
    name: str
    name_en: str | None = None


class ScheduleOptions(BaseModel):
    groups: list[ScheduleOption]
    buildings: list[ScheduleOption]


class QrCode(Input):
    token: str = Field(min_length=1, max_length=1024)


class Coordinates(Input):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    horizontal_accuracy: float = Field(gt=0, le=100_000)


class QrMark(QrCode):
    # Older clients may still send coordinates. A QR check-in ignores them.
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    horizontal_accuracy: float | None = Field(default=None, gt=0, le=100_000)


class GeoMark(Coordinates):
    schedule_id: UUID


class Mark(BaseModel):
    session_id: UUID
    schedule_id: UUID
    created_at: datetime
    method: Literal["QR", "GEO"]
    status: Literal["PRESENT", "LATE"]


class QrPreview(BaseModel):
    subject: str
    subject_en: str | None = None
    student_name: str
    building_name: str
    building_name_en: str | None = None
    room: str
    room_en: str | None = None
    starts_at: datetime
    max_accuracy_m: int | None = None
    mark: Mark | None


class RosterMark(Mark):
    student_id: UUID
    student_name: str
    has_location: bool


class MarkLocation(BaseModel):
    latitude: float
    longitude: float
    horizontal_accuracy: float
    building_name: str
    building_name_en: str | None = None


class HistoryMark(Mark):
    subject: str
    subject_en: str | None = None
    starts_at: datetime


class ErrorResponse(BaseModel):
    code: str
    message: str
    request_id: str
