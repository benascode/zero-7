package azure

import (
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore/runtime"
)

// runtimePoll is the pause between status checks of long operations.
var runtimePoll = runtime.PollUntilDoneOptions{Frequency: 10 * time.Second}

func str(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
