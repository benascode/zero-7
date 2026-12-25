package kube

import (
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/scheme"
)

// parameterCodec encodes the exec options into the request URL.
var parameterCodec runtime.ParameterCodec = scheme.ParameterCodec
