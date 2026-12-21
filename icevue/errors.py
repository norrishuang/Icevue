"""Domain errors translated into API responses."""


class CatalogConfigurationError(RuntimeError):
    """The catalog configuration is incomplete or invalid."""


class CatalogConnectionError(RuntimeError):
    """The configured catalog could not be reached."""


class TableNotFoundError(RuntimeError):
    """The requested table does not exist."""


class SnapshotChangesNotFoundError(RuntimeError):
    """The requested snapshot or partition is unavailable."""


class SnapshotComparisonError(RuntimeError):
    """A retained snapshot cannot be compared with its parent."""


class SmallFilesNotFoundError(RuntimeError):
    """The requested snapshot or partition is unavailable for diagnosis."""


class MetadataVersionNotFoundError(RuntimeError):
    """The requested metadata version is unavailable."""


class MetadataComparisonError(RuntimeError):
    """The requested metadata versions cannot be compared."""

